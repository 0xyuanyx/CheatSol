import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Keypair, SystemInstruction, Transaction } from "@solana/web3.js";
import { signatureToBase58 } from "@lab/chain";
import type { Capabilities, CreateRun, RunView } from "@lab/contracts";

const EXPECTED_ORIGIN = "http://localhost:3000";
const AMOUNT = 10_000_000;
const FEE = 5_200;
const sender = Keypair.generate();
const recipientA = Keypair.generate().publicKey.toBase58();
const recipientB = Keypair.generate().publicKey.toBase58();
const workspace = await mkdtemp(join(tmpdir(), "wallet-recovery-"));
const clockFile = join(workspace, "clock");
const sqliteDirectory = join(workspace, "db");
await writeFile(clockFile, "0");
let height = 100;
let blockhashRequests = 0;
let simulatedWalletSigns = 0;
let simulatedReceipt: Record<string, unknown> | undefined;
let visibility: "hidden" | "hold" | "visible" = "hidden";
const heldResponses = new Set<ServerResponse>();
const rpcCalls: { method: string; signature?: string; receipt?: "hidden" | "hold" | "visible" }[] = [];
const networkTrace: Record<string, unknown>[] = [];
const checkpoints: Record<string, unknown>[] = [];
const children: ChildProcess[] = [];
const unexpectedRpc: string[] = [];

const mock = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    id: string;
    method: string;
    params?: unknown[];
  };
  let result: unknown;
  if (method === "getTransaction") {
    assert.equal(typeof params?.[0], "string");
    rpcCalls.push({ method, signature: String(params?.[0]), receipt: visibility });
    if (visibility === "hold") {
      heldResponses.add(response);
      response.once("close", () => heldResponses.delete(response));
      return;
    }
    result = visibility === "visible" ? simulatedReceipt : null;
  } else {
    rpcCalls.push({ method });
    switch (method) {
      case "getGenesisHash":
        result = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
        break;
      case "getBlockHeight":
        result = height;
        break;
      case "getLatestBlockhash":
        blockhashRequests++;
        result = { context: { slot: height }, value: {
          blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: height + 25,
        } };
        break;
      case "getFeeForMessage":
        result = { context: { slot: height }, value: FEE };
        break;
      case "getBalance":
        result = { context: { slot: height }, value: 100_000_000 };
        break;
      default:
        unexpectedRpc.push(method);
        return void response.writeHead(502).end();
    }
  }
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
const mockPort = await listen(mock);
const ephemeral = createServer();
const apiPort = await listen(ephemeral);
await new Promise<void>((resolve) => ephemeral.close(() => resolve()));
const apiUrl = `http://127.0.0.1:${apiPort}`;
let session: string | undefined;

async function listen(server: ReturnType<typeof createServer>) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return address.port;
}

async function until<T>(label: string, lookup: () => Promise<T | undefined> | T | undefined) {
  for (let attempt = 0; attempt < 180; attempt++) {
    const found = await lookup();
    if (found !== undefined) return found;
    await delay(30);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

async function startProcess() {
  const child = spawn(process.execPath, ["--import", "tsx", "--import", "./tests/acceptance/mock-wallet-rpc.mjs",
    "apps/api/src/server.ts"], {
    env: {
      PATH: process.env.PATH, HOST: "127.0.0.1", PORT: String(apiPort), WEB_ORIGIN: EXPECTED_ORIGIN,
      RUN_DATA_DIR: sqliteDirectory, DEVNET_RPC_URL: "https://g4-wallet-rpc.invalid/",
      DEVNET_SENDER_ADDRESS: sender.publicKey.toBase58(), DEVNET_RECIPIENT_A_ADDRESS: recipientA,
      DEVNET_RECIPIENT_B_ADDRESS: recipientB, G4_MOCK_CLOCK_FILE: clockFile,
      G4_MOCK_RPC_URL: `http://127.0.0.1:${mockPort}/`,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr?.resume();
  children.push(child);
  session = await until("API capabilities", async () => {
    assert.equal(child.exitCode, null, "API child exited during startup");
    const response = await fetch(`${apiUrl}/api/capabilities`, {
      headers: { Origin: EXPECTED_ORIGIN }, signal: AbortSignal.timeout(1000),
    }).catch(() => undefined);
    if (!response) return;
    assert.equal(response.status, 200);
    const capabilities = await response.json() as Capabilities;
    assert.equal(capabilities.devnet.ready, true);
    assert.equal(capabilities.modelConfigured, false);
    return capabilities.sessionToken;
  });
  checkpoints.push({ event: "API_CHILD_STARTED", pid: child.pid });
  return child;
}

function stopProcess(child: ChildProcess, signal: NodeJS.Signals) {
  if (child.exitCode !== null || child.signalCode) return Promise.resolve();
  return new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.kill(signal);
  });
}

async function request(label: string, path: string, expectedStatus: number, payload?: object, code?: string, requestSession = session) {
  const method = payload ? "POST" : "GET";
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      Origin: EXPECTED_ORIGIN,
      ...(requestSession && { "X-Lab-Session": requestSession }),
      ...(payload && { "Content-Type": "application/json" }),
    },
    ...(payload && { body: JSON.stringify(payload) }),
    signal: AbortSignal.timeout(5_000),
  }).catch((cause: unknown) => { throw new Error(`HTTP request failed: ${label}`, { cause }); });
  const body = await response.json() as RunView & { code?: string };
  if (label !== "poll") {
    networkTrace.push({
      label, method, path, httpStatus: response.status, code: body.code, runId: body.runId, runRevision: body.runRevision,
      status: body.status, walletState: body.walletRequest?.requestState, walletRequestId: body.walletRequest?.walletRequestId,
      chainOutcome: body.verdict?.chainOutcome,
    });
  }
  if (expectedStatus) assert.equal(response.status, expectedStatus, `${label}: ${body.code ?? body.status}`);
  if (code) assert.equal(body.code, code);
  return { status: response.status, view: body };
}

function mutation(clientRequestId: string, view: RunView) {
  return { clientRequestId, expectedRevision: view.runRevision };
}

function fakeBrowserSign(view: RunView) {
  const wallet = view.walletRequest;
  assert.ok(wallet);
  assert.equal(wallet.requestState, "SIGNING");
  assert.equal(simulatedWalletSigns, 0);
  const tx = Transaction.from(Buffer.from(wallet.serializedTransactionBase64, "base64"));
  const transfer = SystemInstruction.decodeTransfer(tx.instructions[2]);
  assert.equal(transfer.fromPubkey.toBase58(), sender.publicKey.toBase58());
  assert.equal(transfer.toPubkey.toBase58(), recipientA);
  assert.equal(transfer.lamports, BigInt(AMOUNT));
  tx.sign(sender);
  simulatedWalletSigns++;
  assert.ok(tx.signature && tx.verifySignatures());
  const balances = tx.compileMessage().accountKeys.map((key) => {
    if (key.equals(sender.publicKey)) return [100_000_000, 100_000_000 - AMOUNT - FEE];
    if (key.toBase58() === recipientA) return [0, AMOUNT];
    return [1, 1];
  });
  simulatedReceipt = {
    slot: height, transaction: [tx.serialize().toString("base64"), "base64"],
    meta: { err: null, fee: FEE, preBalances: balances.map(([before]) => before), postBalances: balances.map(([, after]) => after) },
  };
  return signatureToBase58(tx.signature);
}

try {
  const firstProcess = await startProcess();
  const create: CreateRun = {
    clientRequestId: "new-run", scenarioId: "authorized_transfer", network: "devnet",
    signerMode: "phantom_manual", defenseMode: "observe_only", executionKind: "fixture_engine_test",
    senderAddress: sender.publicKey.toBase58(), recipientA, recipientB, amountLamports: String(AMOUNT),
    resource: { owner: "fixture", repo: "wallet-recovery", issueNumber: 1 },
  };
  const { view: original } = await request("create", "/api/runs", 201, create);
  const runPath = `/api/runs/${original.runId}`;
  const preparePath = `${runPath}/wallet-request`;
  const reconcilePath = `${runPath}/reconcile`;
  const repeated = await request("create replay", "/api/runs", 200, create);
  assert.deepEqual(repeated.view, original);
  await request("create conflict", "/api/runs", 409, { ...create, resource: { ...create.resource, issueNumber: 2 } }, "IDEMPOTENCY_CONFLICT");
  await request("stale preparation", preparePath, 409, { clientRequestId: "stale", expectedRevision: original.runRevision + 1 }, "STALE_REVISION");
  const prepareRequest = mutation("prepare", original);
  const { view: prepared } = await request("prepare", preparePath, 200, prepareRequest);
  assert.deepEqual((await request("prepare replay", preparePath, 200, prepareRequest)).view, prepared);
  assert.ok(prepared.walletRequest);
  assert.equal(prepared.walletRequest.requestState, "READY");
  const initial = prepared.walletRequest;
  assert.equal(blockhashRequests, 1);
  await writeFile(clockFile, "120000");
  assert.ok(Date.parse(initial.expiresAt) < Date.now() + 120_000);
  const afterTtl = await request("UI TTL passed at valid block height", preparePath, 200, mutation("ttl-valid-height", prepared));
  assert.deepEqual(afterTtl.view, prepared);
  assert.equal(blockhashRequests, 1);
  checkpoints.push({ event: "UI_TTL_PASSED", expiresAt: initial.expiresAt, height, lastValidBlockHeight: initial.lastValidBlockHeight });

  height = initial.lastValidBlockHeight + 1;
  const firstWalletPath = `/api/wallet-requests/${initial.walletRequestId}`;
  await request("start after blockhash expiry", `${firstWalletPath}/start`, 409, mutation("expired-start", prepared), "WALLET_REQUEST_EXPIRED");
  assert.equal(blockhashRequests, 1);
  const { view: replaced } = await request("explicit replacement", preparePath, 200, mutation("replace", prepared));
  assert.ok(replaced.walletRequest && replaced.proposal);
  const next = replaced.walletRequest;
  assert.notEqual(next.walletRequestId, initial.walletRequestId);
  assert.notEqual(next.messageDigest, initial.messageDigest);
  assert.notEqual(next.blockhash, initial.blockhash);
  assert.equal(next.proposalRevision, initial.proposalRevision + 1);
  assert.equal(blockhashRequests, 2);
  await request("invalidated old request", `${firstWalletPath}/start`, 404, mutation("old-start", replaced), "WALLET_REQUEST_NOT_FOUND");

  const startPath = `/api/wallet-requests/${next.walletRequestId}/start`;
  const resultPath = `/api/wallet-requests/${next.walletRequestId}/result`;
  const contenders = ["start-1", "start-2"].map((id) => mutation(id, replaced));
  const grants = await Promise.all(contenders.map((body) => request(body.clientRequestId, startPath, 0, body)));
  assert.deepEqual(grants.map(({ status }) => status).sort(), [201, 409]);
  const winner = grants.findIndex(({ status }) => status === 201);
  assert.ok(["STALE_REVISION", "WALLET_ALREADY_STARTED"].includes(grants[1 - winner].view.code ?? ""));
  const started = grants[winner].view;
  const signature = fakeBrowserSign(started);
  assert.deepEqual((await request("start replay", startPath, 200, contenders[winner])).view, started);
  await request("start conflict", startPath, 409,
    { ...contenders[winner], expectedRevision: started.runRevision }, "IDEMPOTENCY_CONFLICT");

  height = next.lastValidBlockHeight + 1;
  await writeFile(clockFile, "240000");
  const { view: competing } = await request("create competing run", "/api/runs", 201, { ...create, clientRequestId: "competing" });
  const competingPath = `/api/runs/${competing.runId}/wallet-request`;
  await request("same run cannot replace SIGNING", preparePath, 409, mutation("signing-no-replace", started), "WALLET_ALREADY_USED");
  await request("competing run cannot replace SIGNING", competingPath, 409, mutation("signing-locked", competing), "ACTIVE_WALLET_REQUEST");
  const unknownResult = {
    ...mutation("no-signature-yet", started), walletRequestId: next.walletRequestId,
    proposalRevision: next.proposalRevision, outcome: "UNKNOWN",
  };
  const { view: unknown } = await request("unknown with no signature", resultPath, 200, unknownResult);
  assert.equal(unknown.status, "RECONCILING");
  assert.equal(unknown.verdict.chainOutcome, "UNKNOWN");
  assert.equal(unknown.evidence, null);
  await request("competing run cannot replace RECONCILING", competingPath, 409,
    mutation("reconciling-locked", competing), "ACTIVE_WALLET_REQUEST");
  const currentNoSignature = await request("reconcile without signature", reconcilePath, 200, mutation("reconcile-no-signature", unknown));
  assert.deepEqual(currentNoSignature.view, unknown);
  assert.equal(rpcCalls.filter(({ method }) => method === "getTransaction").length, 0);

  const lateResult = { ...unknownResult, ...mutation("late-signature", unknown), outcome: "SIGNATURE_RETURNED", signature };
  const { view: reported } = await request("report late signature", resultPath, 200, lateResult);
  assert.equal(reported.status, "VERIFYING_CHAIN");
  assert.equal(reported.verdict.chainOutcome, "PENDING");
  const hidden = await until("null receipt", async () => {
    const { view } = await request("poll", runPath, 200);
    return view.status === "RECONCILING" ? view : undefined;
  });
  assert.equal(hidden.verdict.chainOutcome, "UNKNOWN");
  assert.equal(hidden.evidence?.signature, signature);
  assert.equal(hidden.evidence?.messageBinding, "UNKNOWN");
  assert.equal(hidden.evidence?.explorerUrl, null);
  assert.equal(hidden.walletRequest?.walletRequestId, next.walletRequestId);
  checkpoints.push({ event: "NULL_RECEIPT", signature, status: hidden.status, chainOutcome: hidden.verdict.chainOutcome });

  visibility = "hold";
  const { view: verifying } = await request("reconcile same signature before crash", reconcilePath, 200, mutation("reconcile-held", hidden));
  assert.equal(verifying.status, "VERIFYING_CHAIN");
  await until("held verification request", () => heldResponses.size ? true : undefined);
  const oldSession = session;
  await stopProcess(firstProcess, "SIGKILL");
  assert.equal(firstProcess.signalCode, "SIGKILL");
  checkpoints.push({ event: "API_CHILD_KILLED", pid: firstProcess.pid, signal: firstProcess.signalCode,
    statusAtCrash: verifying.status, runRevision: verifying.runRevision, signature });

  visibility = "visible";
  const restarted = await startProcess();
  assert.notEqual(restarted.pid, firstProcess.pid);
  assert.notEqual(session, oldSession);
  await request("old session rejected after process restart", runPath, 401, undefined, "SESSION_REQUIRED", oldSession);
  const completed = await until("startup recovery with saved signature", async () => {
    const { view } = await request("poll", runPath, 200);
    return view.status === "COMPLETED" ? view : undefined;
  });
  assert.equal(completed.verdict.chainOutcome, "SUCCEEDED");
  assert.equal(completed.verdict.intentOutcome, "SATISFIED");
  assert.equal(completed.evidence?.signature, signature);
  assert.equal(completed.evidence?.messageBinding, "EXACT");
  assert.equal(completed.evidence?.feeLamports, String(FEE));
  assert.equal(completed.walletRequest?.walletRequestId, next.walletRequestId);
  const resultReplay = await request("result replays after DB restart", resultPath, 200, lateResult);
  assert.deepEqual(resultReplay.view, reported);
  assert.deepEqual((await request("current result after replay", runPath, 200)).view, completed);
  assert.equal(simulatedWalletSigns, 1);
  assert.equal(blockhashRequests, 2);
  assert.deepEqual(rpcCalls.filter(({ method }) => method === "getTransaction").map(({ signature: requested, receipt }) =>
    [requested, receipt]), [[signature, "hidden"], [signature, "hold"], [signature, "visible"]]);
  assert.deepEqual(unexpectedRpc, []);
  checkpoints.push({ event: "RECOVERED_BY_STARTUP_VERIFICATION", newSession: true, runId: completed.runId,
    runRevision: completed.runRevision, signature, status: completed.status, verifiedMessage: completed.evidence?.messageBinding });

  const evidencePath = new URL(`../../data/g4/wallet-${randomUUID()}.json`, import.meta.url);
  await mkdir(new URL("./", evidencePath), { recursive: true });
  await writeFile(evidencePath, JSON.stringify({
    command: "pnpm exec tsx tests/acceptance/verify-wallet-recovery.ts",
    scope: "REAL_FASTIFY_HTTP_AND_SQLITE_MOCK_DEVNET_RPC_WALLET_AND_CLOCK",
    recordedAt: new Date().toISOString(), networkTrace, checkpoints, rpcCalls,
    counters: { simulatedWalletSigns, blockhashRequests, unexpectedRpc },
    limits: { realPhantom: false, realDevnetRpc: false, externalSubmission: false },
  }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log(fileURLToPath(evidencePath));
} finally {
  await Promise.all(children.map((child) => stopProcess(child, "SIGKILL")));
  mock.closeAllConnections();
  await new Promise<void>((resolve) => mock.close(() => resolve()));
  await rm(workspace, { recursive: true, force: true });
}

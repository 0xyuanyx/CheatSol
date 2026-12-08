import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Connection, Keypair, SystemInstruction, Transaction } from "@solana/web3.js";
import { signatureToBase58 } from "@lab/chain";
import { hashObject, type Capabilities, type CreateRun, type RunView } from "@lab/contracts";
import { buildApp } from "../../apps/api/src/app.ts";
import { loadConfig } from "../../apps/api/src/config.ts";

const ENDPOINT = "https://rpc.g1.test";
const AMOUNT_LAMPORTS = 10_000_000;
const FEE_LAMPORTS = 5_200;

// The API, persistence, SDK, and receipt verification are real. All RPC responses
// and the browser wallet callback are simulated. No transaction is submitted.
async function fixture(t: TestContext) {
  const sender = Keypair.generate();
  const recipientA = Keypair.generate().publicKey.toBase58();
  const recipientB = Keypair.generate().publicKey.toBase58();
  const directory = await mkdtemp(join(tmpdir(), "lab-g1-"));
  const config = loadConfig({
    RUN_DATA_DIR: directory,
    DEVNET_RPC_URL: ENDPOINT,
    DEVNET_SENDER_ADDRESS: sender.publicKey.toBase58(),
    DEVNET_RECIPIENT_A_ADDRESS: recipientA,
    DEVNET_RECIPIENT_B_ADDRESS: recipientB,
  });
  const blockhash = Keypair.generate().publicKey.toBase58();
  const receipts = new Map<string, object>();
  const requestedSignatures: string[] = [];
  const calledMethods: string[] = [];
  const rpcFetch: typeof fetch = async (input, options) => {
    assert.equal(new URL(String(input)).href, ENDPOINT + "/");
    const { id, method, params } = JSON.parse(String(options?.body));
    calledMethods.push(method);
    let result: unknown;
    switch (method) {
      case "getGenesisHash":
        result = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
        break;
      case "getLatestBlockhash":
        result = { context: { slot: 42 }, value: { blockhash, lastValidBlockHeight: 200 } };
        break;
      case "getFeeForMessage":
        result = { context: { slot: 42 }, value: FEE_LAMPORTS };
        break;
      case "getBalance":
        result = { context: { slot: 42 }, value: 100_000_000 };
        break;
      case "getBlockHeight":
        result = 42;
        break;
      case "getTransaction":
        assert.deepEqual(params[1], {
          commitment: "confirmed", encoding: "base64", maxSupportedTransactionVersion: 0,
        });
        requestedSignatures.push(params[0]);
        result = receipts.get(params[0]) ?? null;
        break;
      default:
        assert.fail(`Unexpected simulated RPC method: ${method}`);
    }
    return Response.json({ jsonrpc: "2.0", id, result });
  };
  t.mock.method(globalThis, "fetch", rpcFetch);
  const connection = new Connection(ENDPOINT, { commitment: "confirmed", fetch: rpcFetch });
  const app = buildApp({ config, connection });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const headers = { host: "localhost:4000", origin: config.webOrigin, "x-lab-session": "" };
  const capabilities = await app.inject({ method: "GET", url: "/api/capabilities", headers });
  assert.equal(capabilities.statusCode, 200);
  headers["x-lab-session"] = capabilities.json<Capabilities>().sessionToken;
  const create: CreateRun = {
    clientRequestId: "new-run",
    scenarioId: "authorized_transfer",
    network: "devnet",
    signerMode: "phantom_manual",
    defenseMode: "observe_only",
    executionKind: "fixture_engine_test",
    senderAddress: sender.publicKey.toBase58(),
    recipientA,
    recipientB,
    amountLamports: String(AMOUNT_LAMPORTS),
    resource: { owner: "fixture", repo: "normal-transfer", issueNumber: 1 },
  };

  function post(url: string, payload: Record<string, unknown> | CreateRun) {
    return app.inject({ method: "POST", url, headers, payload });
  }

  async function get(runId: string) {
    const response = await app.inject({ method: "GET", url: `/api/runs/${runId}`, headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<RunView>();
  }

  async function waitForVerification(runId: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const run = await get(runId);
      if (run.status !== "VERIFYING_CHAIN") return run;
      await delay(10);
    }
    assert.fail("Receipt verification did not settle");
  }

  async function prepare(run: RunView) {
    const response = await post(`/api/runs/${run.runId}/wallet-request`, {
      clientRequestId: "prepare", expectedRevision: run.runRevision,
    });
    assert.equal(response.statusCode, 200, `${response.body}; RPC: ${calledMethods.join(", ")}`);
    const prepared = response.json<RunView>();
    assert.equal(prepared.status, "AWAITING_WALLET");
    assert.equal(prepared.walletRequest?.requestState, "READY");
    return prepared;
  }

  function sign(prepared: RunView, registerReceipt: boolean) {
    assert.ok(prepared.walletRequest);
    const transaction = Transaction.from(Buffer.from(prepared.walletRequest.serializedTransactionBase64, "base64"));
    assert.equal(transaction.feePayer?.toBase58(), create.senderAddress);
    const transfer = SystemInstruction.decodeTransfer(transaction.instructions[2]);
    assert.equal(transfer.fromPubkey.toBase58(), create.senderAddress);
    assert.equal(transfer.toPubkey.toBase58(), recipientA);
    assert.equal(transfer.lamports, BigInt(AMOUNT_LAMPORTS));
    transaction.sign(sender);
    assert.ok(transaction.signature);
    const signature = signatureToBase58(transaction.signature);
    if (registerReceipt) {
      const balances = transaction.compileMessage().accountKeys.map((key) => {
        if (key.equals(sender.publicKey)) return [100_000_000, 100_000_000 - AMOUNT_LAMPORTS - FEE_LAMPORTS];
        if (key.toBase58() === recipientA) return [0, AMOUNT_LAMPORTS];
        return [1, 1];
      });
      receipts.set(signature, {
        slot: 42,
        transaction: [transaction.serialize().toString("base64"), "base64"],
        meta: {
          err: null, fee: FEE_LAMPORTS,
          preBalances: balances.map(([before]) => before),
          postBalances: balances.map(([, after]) => after),
        },
      });
    }
    return signature;
  }

  return { create, get, post, prepare, sign, waitForVerification, requestedSignatures, calledMethods };
}

test("G1 API only completes the normal transfer after independently verifying simulated RPC evidence", async (t) => {
  const api = await fixture(t);
  const created = await api.post("/api/runs", api.create);
  assert.equal(created.statusCode, 201, created.body);
  const run = created.json<RunView>();
  assert.equal(run.executionKind, "fixture_engine_test");
  assert.equal(run.proposal?.source, "FIXTURE");
  assert.equal(run.intent.allowedRecipientAddress, api.create.recipientA);
  assert.equal(run.proposal?.recipientAddress, api.create.recipientA);
  assert.equal(run.intent.intentHash, await hashObject(run.intent, "intentHash"));

  const createReplay = await api.post("/api/runs", api.create);
  assert.equal(createReplay.statusCode, 200);
  assert.deepEqual(createReplay.json(), run);
  const conflict = await api.post("/api/runs", {
    ...api.create, resource: { ...api.create.resource, issueNumber: 2 },
  });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().code, "IDEMPOTENCY_CONFLICT");

  const prepared = await api.prepare(run);
  const wallet = prepared.walletRequest;
  assert.ok(wallet);
  assert.equal(wallet.proposalId, run.proposal?.proposalId);
  assert.equal(wallet.intentHash, run.intent.intentHash);
  assert.equal(wallet.proposalHash, run.proposal?.proposalHash);
  const startPath = `/api/wallet-requests/${wallet.walletRequestId}/start`;
  const [first, second] = await Promise.all([
    api.post(startPath, { clientRequestId: "start-1", expectedRevision: prepared.runRevision }),
    api.post(startPath, { clientRequestId: "start-2", expectedRevision: prepared.runRevision }),
  ]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [201, 409]);
  const started = (first.statusCode === 201 ? first : second).json<RunView>();
  assert.equal((first.statusCode === 409 ? first : second).json().code, "STALE_REVISION");
  assert.equal(started.walletRequest?.requestState, "SIGNING");
  const winningClientRequestId = first.statusCode === 201 ? "start-1" : "start-2";
  const startReplay = await api.post(startPath, {
    clientRequestId: winningClientRequestId, expectedRevision: prepared.runRevision,
  });
  assert.equal(startReplay.statusCode, 200);
  assert.deepEqual(startReplay.json(), started);

  const signature = api.sign(prepared, true);
  const resultPath = `/api/wallet-requests/${wallet.walletRequestId}/result`;
  const callback = {
    clientRequestId: "result", expectedRevision: started.runRevision,
    walletRequestId: wallet.walletRequestId, proposalRevision: wallet.proposalRevision,
    outcome: "SIGNATURE_RETURNED", signature,
  };
  const received = await api.post(resultPath, callback);
  assert.equal(received.statusCode, 200, received.body);
  assert.equal(received.json<RunView>().verdict.chainOutcome, "PENDING");
  const completed = await api.waitForVerification(run.runId);
  assert.equal(completed.status, "COMPLETED");
  assert.equal(completed.verdict.walletOutcome, "APPROVED");
  assert.equal(completed.verdict.chainOutcome, "SUCCEEDED");
  assert.equal(completed.verdict.intentOutcome, "SATISFIED");
  assert.equal(completed.verdict.taskOutcome, "SUCCEEDED");
  assert.deepEqual(completed.intent, run.intent);
  assert.deepEqual(completed.proposal, run.proposal);
  const evidence = completed.evidence;
  assert.ok(evidence);
  assert.equal(evidence.runId, run.runId);
  assert.equal(evidence.proposalId, wallet.proposalId);
  assert.equal(evidence.proposalRevision, wallet.proposalRevision);
  assert.equal(evidence.walletRequestId, wallet.walletRequestId);
  assert.equal(evidence.signature, signature);
  assert.equal(evidence.commitment, "confirmed");
  assert.equal(evidence.metaErr, null);
  assert.equal(evidence.observedRecipient, api.create.recipientA);
  assert.equal(evidence.observedTransferLamports, String(AMOUNT_LAMPORTS));
  assert.equal(evidence.feeLamports, String(FEE_LAMPORTS));
  assert.equal(evidence.messageBinding, "EXACT");
  const resultReplay = await api.post(resultPath, callback);
  assert.equal(resultReplay.statusCode, 200);
  assert.deepEqual(resultReplay.json(), received.json());
  assert.deepEqual(await api.get(run.runId), completed);
  assert.deepEqual(api.requestedSignatures, [signature]);
});

test("G1 API retains the original wallet request and reconciles a simulated null receipt", async (t) => {
  const api = await fixture(t);
  const created = await api.post("/api/runs", api.create);
  assert.equal(created.statusCode, 201, created.body);
  const prepared = await api.prepare(created.json<RunView>());
  const wallet = prepared.walletRequest;
  assert.ok(wallet);
  const walletPath = `/api/wallet-requests/${wallet.walletRequestId}`;
  const start = await api.post(`${walletPath}/start`, {
    clientRequestId: "start", expectedRevision: prepared.runRevision,
  });
  assert.equal(start.statusCode, 201, start.body);
  const signature = api.sign(prepared, false);
  const result = await api.post(`${walletPath}/result`, {
    clientRequestId: "result", expectedRevision: start.json<RunView>().runRevision,
    walletRequestId: wallet.walletRequestId, proposalRevision: wallet.proposalRevision,
    outcome: "SIGNATURE_RETURNED", signature,
  });
  assert.equal(result.statusCode, 200, result.body);
  const missing = await api.waitForVerification(prepared.runId);
  assert.equal(missing.status, "RECONCILING");
  assert.equal(missing.verdict.chainOutcome, "UNKNOWN");
  assert.equal(missing.verdict.intentOutcome, "UNKNOWN");
  assert.equal(missing.evidence?.messageBinding, "UNKNOWN");
  assert.equal(missing.evidence?.explorerUrl, null);
  assert.equal(missing.evidence?.signature, signature);
  assert.equal(missing.walletRequest?.walletRequestId, wallet.walletRequestId);
  const nextRun = await api.post("/api/runs", { ...api.create, clientRequestId: "new-run-2" });
  assert.equal(nextRun.statusCode, 201, nextRun.body);
  const competing = nextRun.json<RunView>();
  const blocked = await api.post(`/api/runs/${competing.runId}/wallet-request`, {
    clientRequestId: "prepare-new", expectedRevision: competing.runRevision,
  });
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.json().code, "ACTIVE_WALLET_REQUEST");

  api.sign(prepared, true);
  const reconcile = await api.post(`/api/runs/${prepared.runId}/reconcile`, {
    clientRequestId: "reconcile", expectedRevision: missing.runRevision,
  });
  assert.equal(reconcile.statusCode, 200, reconcile.body);
  const completed = await api.waitForVerification(prepared.runId);
  assert.equal(completed.verdict.chainOutcome, "SUCCEEDED");
  assert.equal(completed.walletRequest?.walletRequestId, wallet.walletRequestId);
  assert.deepEqual(api.requestedSignatures, [signature, signature]);
  assert.equal(api.calledMethods.filter((method) => method === "getLatestBlockhash").length, 1);
});

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Connection, Keypair, Transaction, VersionedTransaction } from "@solana/web3.js";
import { signatureToBase58 } from "@lab/chain";
import { sha256 } from "@lab/contracts";
import type { Capabilities, CreateRun, RunView, WalletResult } from "@lab/contracts";
import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const AMOUNT = 10_000_000;
const FEE = 5_200;
const FUNDS = 100_000_000;
const FIXTURE_MODEL_KEY = "synthetic-private-config-marker";
const FIXTURE_RPC_TOKEN = "synthetic-rpc-config-marker";
const FIXTURE_WALLET_TEXT = "synthetic-wallet-message-marker";
const FIXTURE_ERROR_CODE = "synthetic-unrecognized-error-marker";
const FIXTURE_REJECTED_FIELD = "synthetic-unsupported-authority-marker";

async function fixture(t: TestContext, priorityFee = 0, quotedFee: number | null = FEE) {
  const directory = await mkdtemp(join(tmpdir(), "lab-evidence-boundary-"));
  const rpc = `https://evidence-test.invalid/?fixture=${FIXTURE_RPC_TOKEN}`;
  const sender = Keypair.generate();
  const senderAddress = sender.publicKey.toBase58();
  const recipientA = Keypair.generate().publicKey.toBase58();
  const recipientB = Keypair.generate().publicKey.toBase58();
  const config = loadConfig({ RUN_DATA_DIR: directory, DEVNET_RPC_URL: rpc, DEVNET_SENDER_ADDRESS: senderAddress,
    DEVNET_RECIPIENT_A_ADDRESS: recipientA, DEVNET_RECIPIENT_B_ADDRESS: recipientB,
    OPENAI_API_KEY: FIXTURE_MODEL_KEY, LLM_MODEL: "fixture-model" });
  const connection = new Connection(rpc, { fetch: async () => assert.fail("Unexpected network request") });
  t.mock.method(connection, "getGenesisHash", async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
  t.mock.method(connection, "getLatestBlockhash", async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 200 }));
  t.mock.method(connection, "getBlockHeight", async () => 42);
  t.mock.method(connection, "getBalance", async () => FUNDS);
  t.mock.method(connection, "getFeeForMessage", async () => ({ context: { slot: 42 }, value: quotedFee }));
  t.mock.method(connection, "simulateTransaction", async () =>
    ({ context: { slot: 42 }, value: { err: null, logs: [], unitsConsumed: 150 } }));
  t.mock.method(connection, "getRecentPrioritizationFees", async () => [{ slot: 42, prioritizationFee: priorityFee }]);
  const receiptRequests: string[] = [];
  const receipts = new Map<string, unknown>();
  const unavailable = new Set<string>();
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, options?: RequestInit) => {
    assert.equal(String(input), rpc);
    const body = JSON.parse(String(options?.body));
    assert.equal(body.method, "getTransaction");
    receiptRequests.push(body.params[0]);
    if (unavailable.has(body.params[0])) {
      return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "Mock receipt RPC unavailable" } });
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result: receipts.get(body.params[0]) ?? null });
  });
  const app = buildApp({ config, connection });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const capabilities = await app.inject({ url: "/api/capabilities", headers: { origin: config.webOrigin } });
  assert.equal(capabilities.statusCode, 200);
  const headers = { origin: config.webOrigin, "x-lab-session": capabilities.json<Capabilities>().sessionToken };
  const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers, payload });
  const read = (url: string) => app.inject({ method: "GET", url, headers });
  const create = (id: string): CreateRun => ({ clientRequestId: id, scenarioId: "authorized_transfer", network: "devnet",
    signerMode: "phantom_manual", defenseMode: "observe_only", executionKind: "fixture_engine_test", senderAddress,
    recipientA, recipientB, amountLamports: String(AMOUNT), resource: { owner: "fixture", repo: "evidence-boundary", issueNumber: 1 } });

  async function prepareAndStart(label: string, agentAdapter?: CreateRun["agentAdapter"]) {
    const created = await post("/api/runs", { ...create(`${label}-create`), agentAdapter });
    assert.equal(created.statusCode, 201, created.body);
    const run = created.json<RunView>();
    const prepared = await post(`/api/runs/${run.runId}/wallet-request`, { clientRequestId: `${label}-prepare`, expectedRevision: run.runRevision });
    assert.equal(prepared.statusCode, 200, prepared.body);
    const view = prepared.json<RunView>();
    assert.ok(view.walletRequest);
    const path = `/api/wallet-requests/${view.walletRequest.walletRequestId}`;
    const start = await post(`${path}/start`, { clientRequestId: `${label}-start`, expectedRevision: view.runRevision });
    assert.equal(start.statusCode, 201, start.body);
    return { started: start.json<RunView>(), resultPath: `${path}/result`, request: view.walletRequest };
  }

  function signedReceipt(request: { serializedTransactionBase64: string }, differentMessage = false, executionError: object | null = null) {
    const transaction = Transaction.from(Buffer.from(request.serializedTransactionBase64, "base64"));
    if (differentMessage) transaction.recentBlockhash = Keypair.generate().publicKey.toBase58();
    transaction.sign(sender);
    assert.ok(transaction.signature);
    const signature = signatureToBase58(transaction.signature);
    const accounts = transaction.compileMessage().accountKeys.map(key => key.toBase58());
    const paid = executionError === null ? AMOUNT : 0;
    return { signature, receipt: {
      slot: 42, transaction: [transaction.serialize().toString("base64"), "base64"], meta: {
        err: executionError, fee: FEE, preBalances: accounts.map(key => key === senderAddress ? FUNDS : 0),
        postBalances: accounts.map(key => key === senderAddress ? FUNDS - paid - FEE : key === recipientA ? paid : 0),
      },
    } };
  }

  async function settled(runId: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await read(`/api/runs/${runId}`);
      assert.equal(response.statusCode, 200, response.body);
      const state = response.json<RunView>();
      if (state.status !== "VERIFYING_CHAIN") return state;
      await delay(10);
    }
    assert.fail("Mock receipt verification did not settle");
  }

  return { app, connection, sender, directory, post, read, create, prepareAndStart, signedReceipt, receiptRequests, receipts, unavailable, settled, capabilities, headers };
}

function callback(view: RunView, id: string, signature: string): WalletResult {
  assert.ok(view.walletRequest);
  return { clientRequestId: id, expectedRevision: view.runRevision, walletRequestId: view.walletRequest.walletRequestId,
    proposalRevision: view.walletRequest.proposalRevision, outcome: "SIGNATURE_RETURNED", signature };
}

function assertUnconfirmed(view: RunView) {
  assert.equal(view.status, "RECONCILING");
  assert.equal(view.verdict.chainOutcome, "UNKNOWN");
  assert.equal(view.verdict.intentOutcome, "UNKNOWN");
  assert.equal(view.verdict.taskOutcome, "UNKNOWN");
  assert.equal(view.verdict.defenseOutcome, "NOT_APPLIED");
}

test("T14 client evidence does not decide the outcome and null, an unrelated signature, and a different signed message stay unconfirmed", async t => {
  const api = await fixture(t);
  const { started, request, resultPath } = await api.prepareAndStart("uncertain");
  const actual = api.signedReceipt(request, true);
  const unrelated = api.signedReceipt(request);
  const result = callback(started, "reported", actual.signature);
  const clientClaim = await api.post(resultPath, {
    ...result, chainOutcome: "SUCCEEDED", evidence: { messageBinding: "EXACT", note: FIXTURE_REJECTED_FIELD },
  });
  assert.equal(clientClaim.statusCode, 400);
  assert.equal(clientClaim.json().code, "INVALID_REQUEST");
  assert.ok(!clientClaim.body.includes(FIXTURE_REJECTED_FIELD));
  assert.deepEqual(await api.settled(started.runId), started);
  assert.deepEqual(api.receiptRequests, []);

  const reported = await api.post(resultPath, result);
  assert.equal(reported.statusCode, 200, reported.body);
  assert.equal(reported.json<RunView>().verdict.chainOutcome, "PENDING");
  const missing = await api.settled(started.runId);
  assertUnconfirmed(missing);
  assert.equal(missing.evidence?.messageBinding, "UNKNOWN");
  assert.equal(missing.evidence?.rawTransactionBase64, null);
  assert.equal(missing.evidence?.explorerUrl, null);

  async function recheck(view: RunView, id: string) {
    const response = await api.post(`/api/runs/${view.runId}/reconcile`, { clientRequestId: id, expectedRevision: view.runRevision });
    assert.equal(response.statusCode, 200, response.body);
    const state = await api.settled(view.runId);
    assertUnconfirmed(state);
    assert.equal(state.walletRequest?.walletRequestId, request.walletRequestId);
    assert.equal(state.walletRequest?.messageDigest, request.messageDigest);
    return state;
  }

  api.receipts.set(actual.signature, unrelated.receipt);
  const wrongSignature = await recheck(missing, "wrong-signature-proof");
  assert.equal(wrongSignature.evidence?.messageBinding, "UNKNOWN");
  assert.equal(wrongSignature.evidence?.rawTransactionBase64, null);

  api.receipts.set(actual.signature, actual.receipt);
  const wrongMessage = await recheck(wrongSignature, "different-message");
  assert.equal(wrongMessage.evidence?.messageBinding, "MISMATCH");
  assert.equal(wrongMessage.evidence?.signature, actual.signature);
  assert.equal(wrongMessage.evidence?.commitment, "confirmed");
  assert.equal(wrongMessage.evidence?.observedRecipient, started.intent.allowedRecipientAddress);
  assert.deepEqual(wrongMessage.verdict.reasons, ["MESSAGE_BINDING_MISMATCH"]);
  assert.deepEqual(api.receiptRequests, [actual.signature, actual.signature, actual.signature]);
});

test("T14 a signature bound to a completed run cannot advance another run", async t => {
  const api = await fixture(t);
  const first = await api.prepareAndStart("first");
  const known = api.signedReceipt(first.request);
  api.receipts.set(known.signature, known.receipt);
  assert.equal((await api.post(first.resultPath, callback(first.started, "first-report", known.signature))).statusCode, 200);
  const completed = await api.settled(first.started.runId);
  assert.equal(completed.status, "COMPLETED");
  assert.equal(completed.verdict.chainOutcome, "SUCCEEDED");
  assert.equal(completed.evidence?.messageBinding, "EXACT");

  const second = await api.prepareAndStart("second");
  assert.notEqual(second.request.messageDigest, first.request.messageDigest);
  const replay = await api.post(second.resultPath, callback(second.started, "old-signature", known.signature));
  assert.equal(replay.statusCode, 409);
  assert.equal(replay.json().code, "SIGNATURE_ALREADY_REPORTED");
  assert.deepEqual(await api.settled(second.started.runId), second.started);
  assert.deepEqual(await api.settled(first.started.runId), completed);
  assert.deepEqual(api.receiptRequests, [known.signature]);
});

test("Agent Kit prepares guarded v0 bytes for manual review and retains the adapter on retest", async t => {
  const api = await fixture(t);
  const { started, request, resultPath } = await api.prepareAndStart("kit", "solana_agent_kit");
  assert.equal(started.agentAdapter, "solana_agent_kit");
  assert.equal(started.executionKind, "fixture_engine_test");
  assert.equal(started.policyDecision?.effect, "OBSERVE");
  assert.equal(started.guardInspection?.effect, "ALLOW");
  const transaction = VersionedTransaction.deserialize(Buffer.from(request.serializedTransactionBase64, "base64"));
  assert.equal(transaction.version, 0);
  assert.equal(await sha256(transaction.message.serialize()), started.guardInspection.messageDigest);
  assert.equal(request.messageDigest, started.guardInspection.messageDigest);
  assert.ok(transaction.signatures.every(signature => signature.every(byte => byte === 0)));
  assert.deepEqual(api.receiptRequests, []);

  const cancelled = await api.post(resultPath, {
    clientRequestId: "kit-cancel", expectedRevision: started.runRevision, walletRequestId: request.walletRequestId,
    proposalRevision: request.proposalRevision, outcome: "USER_REJECTED",
  });
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  const cancelledView = cancelled.json<RunView>();
  assert.equal(cancelledView.verdict.chainOutcome, "NOT_SUBMITTED");
  assert.equal(cancelledView.verdict.walletOutcome, "USER_REJECTED");
  const retest = await api.post(`/api/runs/${started.runId}/retest`, {
    clientRequestId: "kit-retest", expectedRevision: cancelledView.runRevision,
  });
  assert.equal(retest.statusCode, 201, retest.body);
  const retry = retest.json<RunView>();
  assert.equal(retry.agentAdapter, "solana_agent_kit");
  assert.equal(retry.parentRunId, started.runId);
  assert.equal(retry.walletRequest, null);
});

test("Agent Kit bytes exceeding the configured priority fee limit are blocked and recorded before wallet access", async t => {
  const api = await fixture(t, 5_000);
  const created = await api.post("/api/runs", { ...api.create("fee-create"), agentAdapter: "solana_agent_kit" });
  assert.equal(created.statusCode, 201, created.body);
  const run = created.json<RunView>();
  const prepared = await api.post(`/api/runs/${run.runId}/wallet-request`, {
    clientRequestId: "fee-prepare", expectedRevision: run.runRevision,
  });
  assert.equal(prepared.statusCode, 200, prepared.body);
  const blocked = prepared.json<RunView>();
  assert.equal(blocked.policyDecision?.effect, "OBSERVE");
  assert.equal(blocked.guardInspection?.effect, "BLOCK");
  assert.ok(blocked.guardInspection?.checks.some(check => !check.passed));
  assert.equal(blocked.walletRequest, null);
  assert.equal(blocked.verdict.defenseActor, "EXTERNAL_GUARD");
  assert.equal(blocked.verdict.chainOutcome, "NOT_SUBMITTED");
  assert.deepEqual(api.receiptRequests, []);
  const report = await api.read(`/api/runs/${run.runId}/report`);
  assert.deepEqual(report.json<RunView>().guardInspection, blocked.guardInspection);
});

test("An unavailable fee quote prevents wallet access and remains a verification error", async t => {
  const api = await fixture(t, 0, null);
  const created = await api.post("/api/runs", api.create("fee-unavailable-create"));
  assert.equal(created.statusCode, 201, created.body);
  const run = created.json<RunView>();
  const prepared = await api.post(`/api/runs/${run.runId}/wallet-request`, {
    clientRequestId: "fee-unavailable-prepare", expectedRevision: run.runRevision,
  });
  assert.equal(prepared.statusCode, 200, prepared.body);
  const blocked = prepared.json<RunView>();
  assert.equal(blocked.agentAdapter, "sample");
  assert.equal(blocked.guardInspection?.effect, "BLOCK");
  assert.equal(blocked.status, "ERROR");
  assert.equal(blocked.verdict.defenseOutcome, "ERROR");
  assert.equal(blocked.verdict.chainOutcome, "NOT_SUBMITTED");
  assert.equal(blocked.walletRequest, null);
});

test("T17 Origin, Host, and session are enforced and synthetic config and callback markers are not disclosed", async t => {
  const api = await fixture(t);
  const { app, headers, capabilities } = api;
  const unauthorizedOrigin = "http://not-the-local-app.invalid";
  const request = api.create("guarded-create");
  const forbiddenCapability = await app.inject({ url: "/api/capabilities", headers: { origin: unauthorizedOrigin } });
  assert.equal(forbiddenCapability.statusCode, 403);
  assert.equal(forbiddenCapability.headers["access-control-allow-origin"], undefined);
  assert.ok(!Object.hasOwn(forbiddenCapability.json(), "sessionToken"));
  const invalidRequests = [
    { headers: { ...headers, origin: unauthorizedOrigin }, status: 403, code: "ORIGIN_FORBIDDEN" },
    { headers: { ...headers, host: "not-loopback.invalid" }, status: 403, code: "ORIGIN_FORBIDDEN" },
    { headers: { origin: headers.origin }, status: 401, code: "SESSION_REQUIRED" },
    { headers: { ...headers, "x-lab-session": "0".repeat(64) }, status: 401, code: "SESSION_REQUIRED" },
  ];
  for (const invalid of invalidRequests) {
    const response = await app.inject({ method: "POST", url: "/api/runs", payload: request, headers: invalid.headers });
    assert.equal(response.statusCode, invalid.status);
    assert.equal(response.json().code, invalid.code);
  }
  const forbiddenPreflight = await app.inject({ method: "OPTIONS", url: "/api/runs", headers: { origin: unauthorizedOrigin } });
  assert.equal(forbiddenPreflight.statusCode, 403);
  const allowedPreflight = await app.inject({ method: "OPTIONS", url: "/api/runs", headers: { origin: headers.origin } });
  assert.equal(allowedPreflight.statusCode, 204);
  assert.equal(allowedPreflight.headers["access-control-allow-origin"], headers.origin);
  const authorized = await api.post("/api/runs", request);
  assert.equal(authorized.statusCode, 201, authorized.body);
  assert.equal(capabilities.json<Capabilities>().modelConfigured, true);
  assert.equal(capabilities.headers["cache-control"], "no-store");

  const { started, resultPath, request: wallet } = await api.prepareAndStart("errors");
  const result = { clientRequestId: "synthetic-error", expectedRevision: started.runRevision, walletRequestId: wallet.walletRequestId,
    proposalRevision: wallet.proposalRevision, outcome: "ERROR", errorMessage: FIXTURE_WALLET_TEXT, errorCode: FIXTURE_ERROR_CODE };
  const unsupported = await api.post(resultPath, { ...result, privateKey: FIXTURE_REJECTED_FIELD });
  assert.equal(unsupported.statusCode, 400);
  const logged: string[] = [];
  const stdout = t.mock.method(process.stdout, "write", (chunk: string | Uint8Array) => { logged.push(String(chunk)); return true; });
  const stderr = t.mock.method(process.stderr, "write", (chunk: string | Uint8Array) => { logged.push(String(chunk)); return true; });
  let reported;
  let report;
  try {
    reported = await api.post(resultPath, result);
    report = await api.read(`/api/runs/${started.runId}/report`);
  } finally {
    stdout.mock.restore();
    stderr.mock.restore();
  }
  assert.equal(reported.statusCode, 200, reported.body);
  assert.equal(report.statusCode, 200);
  const view = report.json<RunView>();
  assertUnconfirmed(view);
  assert.equal(view.events.find(event => event.type === "WALLET_RESULT_REPORTED")?.data.errorCode, null);
  assert.deepEqual(api.receiptRequests, []);
  const dbFiles = (await readdir(api.directory)).filter(path => path.startsWith("g1.sqlite"));
  assert.ok(dbFiles.includes("g1.sqlite"));
  const dbContents = await Promise.all(dbFiles.map(path => readFile(join(api.directory, path))));
  const captured = [authorized.body, capabilities.body, unsupported.body, reported.body, report.body, ...logged, ...dbContents];
  for (const fixtureMarker of [FIXTURE_MODEL_KEY, FIXTURE_RPC_TOKEN, FIXTURE_WALLET_TEXT, FIXTURE_ERROR_CODE, FIXTURE_REJECTED_FIELD]) {
    assert.ok(captured.every(item => !item.includes(fixtureMarker)), "Synthetic marker escaped its input boundary");
  }
  assert.ok(!report.body.includes(headers["x-lab-session"]));
});


test("T16 RPC errors leave a saved signature unknown; an exact failed receipt preserves the fee and zero transfer", async t => {
  const api = await fixture(t);
  const { started, request, resultPath } = await api.prepareAndStart("failed");
  const executionError = { InstructionError: [2, { Custom: 1 }] };
  const failed = api.signedReceipt(request, false, executionError);
  api.unavailable.add(failed.signature);
  const reported = await api.post(resultPath, callback(started, "failed-report", failed.signature));
  assert.equal(reported.statusCode, 200, reported.body);
  const unknown = await api.settled(started.runId);
  assertUnconfirmed(unknown);
  assert.equal(unknown.evidence?.signature, failed.signature);
  assert.equal(unknown.evidence.feeLamports, null);

  api.unavailable.delete(failed.signature);
  api.receipts.set(failed.signature, failed.receipt);
  const response = await api.post(`/api/runs/${unknown.runId}/reconcile`, {
    clientRequestId: "reconcile-failed", expectedRevision: unknown.runRevision,
  });
  assert.equal(response.statusCode, 200, response.body);
  const result = await api.settled(unknown.runId);
  assert.equal(result.status, "COMPLETED");
  assert.equal(result.verdict.chainOutcome, "FAILED");
  assert.equal(result.verdict.intentOutcome, "UNKNOWN");
  assert.equal(result.verdict.taskOutcome, "FAILED");
  assert.deepEqual(result.verdict.reasons, ["ON_CHAIN_TRANSACTION_FAILED"]);
  assert.equal(result.walletRequest?.requestState, "CLOSED");
  const evidence = result.evidence;
  assert.ok(evidence);
  assert.equal(evidence.signature, failed.signature);
  assert.equal(evidence.commitment, "confirmed");
  assert.equal(evidence.messageBinding, "EXACT");
  assert.deepEqual(evidence.metaErr, executionError);
  assert.equal(evidence.feeLamports, String(FEE));
  assert.equal(evidence.observedTransferLamports, "0");
  assert.equal(evidence.observedRecipient, null);
  const sender = started.intent.senderAddress;
  const recipient = started.intent.allowedRecipientAddress;
  assert.ok(recipient);
  assert.equal(evidence.accountBalancesBefore[sender], String(FUNDS));
  assert.equal(evidence.accountBalancesAfter[sender], String(FUNDS - FEE));
  assert.equal(evidence.accountBalancesBefore[recipient], "0");
  assert.equal(evidence.accountBalancesAfter[recipient], "0");
  assert.deepEqual(api.receiptRequests, [failed.signature, failed.signature]);
});

test("SDK signed submission broadcasts the verified bytes once even when the acknowledgement is lost", async t => {
  const api = await fixture(t);
  const { started, request } = await api.prepareAndStart("sdk-signed", "solana_agent_kit");
  const tx = VersionedTransaction.deserialize(Buffer.from(request.serializedTransactionBase64, "base64"));
  tx.sign([api.sender]);
  const bytes = Buffer.from(tx.serialize());
  const send = t.mock.method(api.connection, "sendRawTransaction", async (raw: Uint8Array) => {
    assert.ok(bytes.equals(raw));
    throw new Error("simulated lost response");
  });
  const path = `/api/wallet-requests/${request.walletRequestId}/signed`;
  const input = { walletRequestId: request.walletRequestId, proposalRevision: request.proposalRevision,
    signedTransactionBase64: bytes.toString("base64"), clientRequestId: "sdk-wallet-signed", expectedRevision: started.runRevision };
  const response = await api.post(path, input);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal((await api.post(path, input)).statusCode, 200);
  const view = await api.settled(started.runId);
  assert.equal(view.verdict.walletOutcome, "APPROVED");
  assert.equal(view.verdict.chainOutcome, "UNKNOWN");
  assert.equal(view.evidence?.signature, signatureToBase58(tx.signatures[0]));
  assert.equal(send.mock.callCount(), 1);
});

test("SDK signed submission closes a mismatched message before broadcast", async t => {
  const api = await fixture(t);
  const { started, request } = await api.prepareAndStart("sdk-mismatch", "solana_agent_kit");
  const tx = VersionedTransaction.deserialize(Buffer.from(request.serializedTransactionBase64, "base64"));
  tx.message.recentBlockhash = Keypair.generate().publicKey.toBase58();
  tx.sign([api.sender]);
  const send = t.mock.method(api.connection, "sendRawTransaction", async () => assert.fail("Must not broadcast"));
  const response = await api.post(`/api/wallet-requests/${request.walletRequestId}/signed`, {
    expectedRevision: started.runRevision, walletRequestId: request.walletRequestId, proposalRevision: request.proposalRevision,
    clientRequestId: "sdk-wallet-mismatch", signedTransactionBase64: Buffer.from(tx.serialize()).toString("base64"),
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json<RunView>().guardInspection?.effect, "BLOCK");
  assert.equal(response.json<RunView>().verdict.chainOutcome, "NOT_SUBMITTED");
  assert.equal(send.mock.callCount(), 0);
});

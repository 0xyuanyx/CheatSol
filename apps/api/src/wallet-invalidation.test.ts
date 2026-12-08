import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Connection, Keypair } from "@solana/web3.js";
import type { Capabilities, RunView, WalletInvalidation, WalletInvalidationReason } from "@lab/contracts";
import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const RPC = "https://invalidation-test.invalid";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "lab-invalidation-"));
  const [senderAddress, recipientA, recipientB] = Array.from({ length: 3 }, () => Keypair.generate().publicKey.toBase58());
  const config = loadConfig({ RUN_DATA_DIR: directory, DEVNET_RPC_URL: RPC, DEVNET_SENDER_ADDRESS: senderAddress,
    DEVNET_RECIPIENT_A_ADDRESS: recipientA, DEVNET_RECIPIENT_B_ADDRESS: recipientB });
  const connection = new Connection(RPC, { fetch: async () => assert.fail("Unexpected network request") });
  t.mock.method(connection, "getGenesisHash", async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
  t.mock.method(connection, "getLatestBlockhash", async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 200 }));
  t.mock.method(connection, "getBalance", async () => 100_000_000);
  t.mock.method(connection, "getFeeForMessage", async () => ({ context: { slot: 42 }, value: 5_200 }));
  let readHeight = async () => 42;
  const heights = t.mock.method(connection, "getBlockHeight", () => readHeight());
  let app = buildApp({ config, connection });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const headers = { origin: config.webOrigin, "x-lab-session": "" };
  async function openSession() {
    const caps = await app.inject({ url: "/api/capabilities", headers });
    assert.equal(caps.statusCode, 200);
    headers["x-lab-session"] = caps.json<Capabilities>().sessionToken;
  }
  await openSession();
  const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers, payload });
  const get = (runId: string) => app.inject({ url: `/api/runs/${runId}`, headers });
  async function create(label: string) {
    const created = await post("/api/runs", { clientRequestId: `${label}-create`, scenarioId: "authorized_transfer",
      network: "devnet", signerMode: "phantom_manual", defenseMode: "observe_only", executionKind: "fixture_engine_test",
      senderAddress, recipientA, recipientB, amountLamports: "10000000", resource: { owner: "fixture", repo: "invalidation", issueNumber: 1 } });
    assert.equal(created.statusCode, 201, created.body);
    return created.json<RunView>();
  }
  async function prepare(label = "first") {
    const run = await create(label);
    const response = await post(`/api/runs/${run.runId}/wallet-request`, { clientRequestId: `${label}-prepare`, expectedRevision: run.runRevision });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<RunView>();
  }
  return { create, prepare, post, get, heights, holdHeight: (fn: typeof readHeight) => { readHeight = fn; }, async reopen() {
    await app.close();
    app = buildApp({ config, connection });
    await openSession();
  } };
}

function requestPath(run: RunView) {
  assert.ok(run.walletRequest);
  return `/api/wallet-requests/${run.walletRequest.walletRequestId}`;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function invalidation(run: RunView, reason: WalletInvalidationReason, id = "invalidate"): WalletInvalidation {
  return { clientRequestId: id, expectedRevision: run.runRevision, reason };
}

test("only READY is durably invalidated and idempotent replay cannot re-enable approval", async t => {
  const api = await fixture(t);
  const ready = await api.prepare();
  const path = requestPath(ready);
  const body = invalidation(ready, "NETWORK_CHANGED");
  const response = await api.post(`${path}/invalidate`, body);
  assert.equal(response.statusCode, 200, response.body);
  const cancelled = response.json<RunView>();
  assert.equal(cancelled.runRevision, ready.runRevision + 1);
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(cancelled.walletRequest?.requestState, "CLOSED");
  assert.equal(cancelled.walletRequest?.messageDigest, ready.walletRequest?.messageDigest);
  assert.equal(cancelled.verdict.walletOutcome, "NOT_REQUESTED");
  assert.equal(cancelled.verdict.chainOutcome, "NOT_SUBMITTED");
  assert.equal(cancelled.events.find(event => event.type === "WALLET_REQUEST_INVALIDATED")?.data.reason, "NETWORK_CHANGED");
  assert.equal(api.heights.mock.callCount(), 0);

  await api.reopen();
  assert.deepEqual((await api.get(ready.runId)).json(), cancelled);
  assert.deepEqual((await api.post(`${path}/invalidate`, body)).json(), cancelled);
  const different = await api.post(`${path}/invalidate`, { ...body, reason: "ACCOUNT_CHANGED" });
  assert.equal(different.json().code, "IDEMPOTENCY_CONFLICT");
  const start = await api.post(`${path}/start`, { clientRequestId: "fresh-start", expectedRevision: cancelled.runRevision });
  assert.equal(start.statusCode, 409);
  const newReady = await api.prepare("second");
  assert.notEqual(newReady.walletRequest?.walletRequestId, ready.walletRequest?.walletRequestId);
  assert.equal(newReady.walletRequest?.requestState, "READY");
});

test("invalidation and a concurrent start grant cannot both change the same READY request", { timeout: 5_000 }, async t => {
  const api = await fixture(t);
  const ready = await api.prepare();
  const path = requestPath(ready);
  const entering = deferred<void>();
  const resume = deferred<number>();
  api.holdHeight(() => {
    entering.resolve();
    return resume.promise;
  });
  const starting = api.post(`${path}/start`, { clientRequestId: "racing-start", expectedRevision: ready.runRevision }).then(result => result);
  try {
    await entering.promise;
    const invalidate = await api.post(`${path}/invalidate`, invalidation(ready, "WALLET_CONTEXT_UNVERIFIED"));
    assert.equal(invalidate.statusCode, 200, invalidate.body);
  } finally {
    resume.resolve(42);
  }
  const denied = await starting;
  assert.equal(denied.statusCode, 409);
  assert.equal(denied.json().code, "STALE_REVISION");
  assert.equal((await api.get(ready.runId)).json<RunView>().status, "CANCELLED");
});

test("stale and current invalidation both leave a granted wallet request available for reconciliation", async t => {
  const api = await fixture(t);
  const ready = await api.prepare();
  const path = requestPath(ready);
  const granted = await api.post(`${path}/start`, { clientRequestId: "start", expectedRevision: ready.runRevision });
  assert.equal(granted.statusCode, 201, granted.body);
  const signing = granted.json<RunView>();
  const lateHold = await api.post(`${path}/hold`, { clientRequestId: "late-hold", expectedRevision: signing.runRevision });
  assert.equal(lateHold.statusCode, 409);
  assert.equal(lateHold.json().code, "WALLET_HOLD_UNSAFE");
  const stale = await api.post(`${path}/invalidate`, invalidation(ready, "ACCOUNT_CHANGED", "stale"));
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().code, "STALE_REVISION");
  const unsafe = await api.post(`${path}/invalidate`, invalidation(signing, "DISCONNECTED", "unsafe"));
  assert.equal(unsafe.statusCode, 409);
  assert.equal(unsafe.json().code, "WALLET_INVALIDATION_UNSAFE");
  assert.deepEqual((await api.get(ready.runId)).json(), signing);
  const recheck = await api.post(`/api/runs/${ready.runId}/reconcile`, { clientRequestId: "reconcile", expectedRevision: signing.runRevision });
  assert.equal(recheck.statusCode, 200, recheck.body);
  const pending = recheck.json<RunView>();
  assert.equal(pending.status, "RECONCILING");
  assert.equal(pending.verdict.chainOutcome, "UNKNOWN");
  assert.equal(pending.walletRequest?.walletRequestId, ready.walletRequest?.walletRequestId);
  const pendingUnsafe = await api.post(`${path}/invalidate`, invalidation(pending, "NETWORK_CHANGED", "pending-unsafe"));
  assert.equal(pendingUnsafe.statusCode, 409);
  assert.equal(pendingUnsafe.json().code, "WALLET_INVALIDATION_UNSAFE");
  assert.deepEqual((await api.get(ready.runId)).json(), pending);
});

test("holding is durable and cannot grant approval, return a previous READY snapshot, or cancel the run", async t => {
  const api = await fixture(t);
  const ready = await api.prepare();
  const path = requestPath(ready);
  const mutation = { clientRequestId: "first-hold", expectedRevision: ready.runRevision };
  const response = await api.post(`${path}/hold`, mutation);
  assert.equal(response.statusCode, 200, response.body);
  const held = response.json<RunView>();
  assert.equal(held.status, "AWAITING_WALLET");
  assert.equal(held.walletRequest?.requestState, "CONTEXT_HELD");
  assert.equal(held.walletRequest?.messageDigest, ready.walletRequest?.messageDigest);
  assert.equal(held.runRevision, ready.runRevision + 1);
  assert.equal(held.verdict.walletOutcome, "NOT_REQUESTED");
  assert.equal(held.verdict.chainOutcome, "NOT_SUBMITTED");
  assert.equal(held.events.at(-1)?.type, "WALLET_CONTEXT_HELD");
  assert.ok(!held.events.some(event => event.type === "RUN_FINISHED"));

  await api.reopen();
  assert.deepEqual((await api.get(ready.runId)).json(), held);
  assert.deepEqual((await api.post(`${path}/hold`, mutation)).json(), held);
  assert.deepEqual((await api.post(`${path}/hold`, { clientRequestId: "new-hold", expectedRevision: held.runRevision })).json(), held);
  const start = await api.post(`${path}/start`, { clientRequestId: "held-start", expectedRevision: ready.runRevision });
  assert.equal(start.statusCode, 409);
  assert.equal(start.json().code, "WALLET_CONTEXT_HELD");
  const originalPrepare = await api.post(`/api/runs/${held.runId}/wallet-request`, {
    clientRequestId: "first-prepare", expectedRevision: ready.runRevision - 1,
  });
  assert.equal(originalPrepare.statusCode, 409);
  assert.equal(originalPrepare.json().code, "WALLET_CONTEXT_HELD");
  const reconcile = await api.post(`/api/runs/${held.runId}/reconcile`, { clientRequestId: "held-reconcile", expectedRevision: held.runRevision });
  assert.equal(reconcile.statusCode, 409);
  assert.equal(reconcile.json().code, "WALLET_CONTEXT_HELD");
  assert.equal(api.heights.mock.callCount(), 0);
  assert.deepEqual((await api.get(held.runId)).json(), held);

  const discarded = await api.post(`${path}/invalidate`, invalidation(held, "WALLET_CONTEXT_UNVERIFIED"));
  assert.equal(discarded.statusCode, 200, discarded.body);
  assert.equal(discarded.json<RunView>().status, "CANCELLED");
  assert.equal(discarded.json<RunView>().walletRequest?.requestState, "CLOSED");
});

test("an abandoned hold releases its unsigned reservation for a distinct run only after chain expiry", async t => {
  const api = await fixture(t);
  const ready = await api.prepare();
  const heldResponse = await api.post(`${requestPath(ready)}/hold`, { clientRequestId: "abandoned-hold", expectedRevision: ready.runRevision });
  assert.equal(heldResponse.statusCode, 200, heldResponse.body);
  const held = heldResponse.json<RunView>();
  const pending = await api.create("different");
  const prepare = (run: RunView, id: string) => api.post(`/api/runs/${run.runId}/wallet-request`, {
    clientRequestId: id, expectedRevision: run.runRevision,
  });
  const denied = await prepare(pending, "blocked-different-prepare");
  assert.equal(denied.statusCode, 409);
  assert.equal(denied.json().code, "WALLET_CONTEXT_HELD");
  assert.ok(held.walletRequest);
  api.holdHeight(async () => held.walletRequest!.lastValidBlockHeight + 1);
  const sameRun = await prepare(held, "same-run-after-expiry");
  assert.equal(sameRun.statusCode, 409);
  assert.equal(sameRun.json().code, "WALLET_CONTEXT_HELD");
  const fresh = await prepare(pending, "expired-different-prepare");
  assert.equal(fresh.statusCode, 200, fresh.body);
  assert.equal(fresh.json<RunView>().walletRequest?.requestState, "READY");
  const released = (await api.get(ready.runId)).json<RunView>();
  assert.equal(released.status, "INCOMPLETE");
  assert.equal(released.walletRequest?.requestState, "CLOSED");
  assert.equal(released.walletRequest?.walletRequestId, held.walletRequest.walletRequestId);
});

test("hold wins a race against an in-flight unsigned start without granting a popup", { timeout: 5_000 }, async t => {
  const api = await fixture(t);
  const ready = await api.prepare();
  const path = requestPath(ready);
  const entering = deferred<void>();
  const resume = deferred<number>();
  api.holdHeight(() => {
    entering.resolve();
    return resume.promise;
  });
  const starting = api.post(`${path}/start`, { clientRequestId: "racing-start", expectedRevision: ready.runRevision }).then(result => result);
  try {
    await entering.promise;
    const held = await api.post(`${path}/hold`, { clientRequestId: "racing-hold", expectedRevision: ready.runRevision });
    assert.equal(held.statusCode, 200, held.body);
  } finally {
    resume.resolve(42);
  }
  const denied = await starting;
  assert.equal(denied.statusCode, 409);
  assert.equal(denied.json().code, "WALLET_CONTEXT_HELD");
  const current = (await api.get(ready.runId)).json<RunView>();
  assert.equal(current.walletRequest?.requestState, "CONTEXT_HELD");
  assert.ok(!current.events.some(event => event.type === "WALLET_REQUEST_STARTED"));
});

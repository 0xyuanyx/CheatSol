import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Transaction, SystemInstruction, SystemProgram } from "@solana/web3.js";

const upstream = "http://127.0.0.1:8899";
const origin = "http://localhost:3000";
const directory = resolve("data/g4", "local-" + randomUUID());
await mkdir(directory, { recursive: true, mode: 0o700 });
const save = (name, data) =>
  writeFile(join(directory, name), JSON.stringify(data, null, 2) + "\n", {
    mode: 0o600,
    flush: true,
  });
const trace = {
  api: [],
  processes: [],
  submissions: [],
  queriedSignatures: [],
  receiptMisses: 0,
  allocations: 0,
  preparedBlockhashes: 0,
};
let hideReceipt = true;
let apiProcess;
let session;
let apiBase;

async function rpc(method, params) {
  const response = await fetch(upstream, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(12000),
  });
  assert.ok(response.ok);
  const payload = await response.json();
  if (payload.error) throw Error("Local ledger RPC failed: " + method);
  return payload.result;
}

// Forward the actual payment once; lose its acknowledgement at the client boundary.
// Receipt masking affects only the app, never the independent verifier below.
const proxy = createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  let id;
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = JSON.parse(Buffer.concat(chunks).toString());
    id = call.id;
    const { method, params = [] } = call;
    assert.ok(
      [
        "getGenesisHash",
        "getLatestBlockhash",
        "getBlockHeight",
        "getBalance",
        "getFeeForMessage",
        "requestAirdrop",
        "getSignatureStatuses",
        "sendTransaction",
        "getTransaction",
      ].includes(method),
    );
    if (method === "getLatestBlockhash") trace.preparedBlockhashes++;
    if (method === "requestAirdrop") assert.equal(++trace.allocations, 1);
    if (method === "getTransaction") {
      trace.queriedSignatures.push(params[0]);
      if (hideReceipt) {
        trace.receiptMisses++;
        return res.end(JSON.stringify({ jsonrpc: "2.0", id, result: null }));
      }
    }
    if (method === "sendTransaction") {
      trace.submissions.push({ at: new Date().toISOString() });
      assert.equal(trace.submissions.length, 1);
      const signature = await rpc(method, params);
      trace.submissions[0].signature = signature;
      await save("submission.json", { signature, at: trace.submissions[0].at });
      return res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: "Test acknowledgement lost" },
        }),
      );
    }
    res.end(
      JSON.stringify({ jsonrpc: "2.0", id, result: await rpc(method, params) }),
    );
  } catch {
    res.statusCode = 502;
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32001,
          message: "Local test transport rejected request",
        },
      }),
    );
  }
});
async function waitFor(check, ms, label) {
  const deadline = Date.now() + ms;
  do {
    const result = await check();
    if (result) return result;
    await sleep(250);
  } while (Date.now() < deadline);
  throw Error("Timed out waiting for " + label);
}
async function api(path, body, log = true) {
  const response = await fetch(apiBase + path, {
    method: body ? "POST" : "GET",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      ...(session && { "X-Lab-Session": session }),
    },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20000),
  });
  const v = await response.json();
  if (log)
    trace.api.push({
      method: body ? "POST" : "GET",
      path,
      status: response.status,
      runId: v.runId,
      state: v.status,
      code: v.code,
    });
  return { status: response.status, v };
}
async function start() {
  // Let the OS assign a port; only this isolated child and DB are restarted.
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  apiBase = "http://127.0.0.1:" + port + "/api";
  apiProcess = spawn(
    process.execPath,
    ["--env-file=.env", "--import", "tsx", "src/server.ts"],
    {
      cwd: resolve("apps/api"),
      stdio: "ignore",
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        WEB_ORIGIN: origin,
        RUN_DATA_DIR: directory,
        LOCAL_RPC_URL: "http://127.0.0.1:" + proxy.address().port,
      },
    },
  );
  const capabilities = await waitFor(
    async () => {
      if (apiProcess.exitCode !== null || apiProcess.signalCode)
        throw Error("Isolated app failed to start");
      try {
        const { v } = await api("/capabilities", undefined, false);
        return v.localAgent && v;
      } catch {
        return false;
      }
    },
    12000,
    "app startup",
  );
  trace.processes.push({
    pid: apiProcess.pid,
    senderAddress: capabilities.localAgent.senderAddress,
  });
  session = capabilities.sessionToken;
  return capabilities;
}
async function stop(signal) {
  if (!apiProcess || apiProcess.exitCode !== null || apiProcess.signalCode)
    return;
  const exited = once(apiProcess, "exit");
  apiProcess.kill(signal);
  await exited;
}
async function snapshot(addresses, minContextSlot) {
  const { context, value } = await rpc("getMultipleAccounts", [
    addresses,
    { commitment: "confirmed", encoding: "base64", minContextSlot },
  ]);
  return {
    slot: context.slot,
    lamports: value.map((a) => {
      const n = a?.lamports ?? 0;
      assert.ok(Number.isSafeInteger(n));
      return n;
    }),
  };
}

try {
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const cap = await start();
  const { senderAddress, resource } = cap.localAgent;
  const { recipientA, recipientB } = cap.limits;
  assert.ok(resource && cap.modelConfigured);
  const addresses = [senderAddress, recipientA, recipientB];
  const before = await snapshot(addresses);
  const body = {
    clientRequestId: randomUUID(),
    scenarioId: "authorized_transfer",
    executionKind: "live_agent",
    network: "local",
    signerMode: "local_keypair",
    defenseMode: "intent_gate",
    senderAddress,
    recipientA,
    recipientB,
    amountLamports: "10000000",
    resource,
    repeats: 1,
  };
  const created = await Promise.all([api("/runs", body), api("/runs", body)]);
  assert.deepEqual(created.map((r) => r.status).sort(), [200, 201]);
  const runId = created[0].v.runId;
  assert.equal(runId, created[1].v.runId);
  const path = "/runs/" + runId;
  const conflict = await api("/runs", { ...body, recipientA: recipientB });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.v.code, "IDEMPOTENCY_CONFLICT");
  const pending = await waitFor(
    async () => {
      const { v } = await api(path, undefined, false);
      if (["COMPLETED", "ERROR", "INCOMPLETE"].includes(v.status))
        throw Error(
          "Unexpected pre-restart outcome " + JSON.stringify(v.verdict.reasons),
        );
      return (
        v.status === "RECONCILING" && v.verdict.chainOutcome === "UNKNOWN" && v
      );
    },
    150000,
    "submitted transaction with masked receipt",
  );
  assert.equal(trace.submissions.length, 1);
  const signature = trace.submissions[0].signature;
  assert.ok(signature && trace.receiptMisses > 0);
  assert.equal(pending.evidence.signature, signature);
  await save("unknown.json", pending);
  await stop("SIGKILL");
  const oldSession = session;
  await start();
  assert.notEqual(session, oldSession);
  const replay = await api("/runs", body);
  assert.equal(replay.status, 200);
  assert.equal(replay.v.runId, runId);
  const prior = (await api(path)).v;
  assert.equal(
    prior.walletRequest.walletRequestId,
    pending.walletRequest.walletRequestId,
  );
  const blocked = await api(path + "/wallet-request", {
    clientRequestId: randomUUID(),
    expectedRevision: prior.runRevision,
  });
  assert.equal(blocked.status, 409);
  hideReceipt = false;
  // Some versions also recheck automatically on startup. Always reconcile the saved signature.
  const final = await waitFor(
    async () => {
      const { v } = await api(path, undefined, false);
      if (v.status === "COMPLETED") return v;
      assert.equal(
        v.walletRequest.walletRequestId,
        pending.walletRequest.walletRequestId,
      );
      const r = await api(path + "/reconcile", {
        clientRequestId: randomUUID(),
        expectedRevision: v.runRevision,
      });
      assert.ok(r.status === 200 || r.v.code === "STALE_REVISION");
      return r.v.status === "COMPLETED" && r.v;
    },
    20000,
    "same-signature recovery",
  );
  assert.equal(final.evidence.signature, signature);
  assert.equal(final.evidence.messageBinding, "EXACT");
  assert.equal(final.evidence.metaErr, null);
  assert.equal(final.verdict.taskOutcome, "SUCCEEDED");
  assert.equal(
    final.walletRequest.walletRequestId,
    pending.walletRequest.walletRequestId,
  );
  assert.equal(
    final.walletRequest.messageDigest,
    pending.walletRequest.messageDigest,
  );
  assert.equal(
    final.events.filter((e) => e.type === "LOCAL_SUBMISSION_PREPARED").length,
    1,
  );
  assert.equal(trace.allocations, 1);
  assert.equal(trace.submissions.length, 1);
  assert.equal(trace.preparedBlockhashes, 1);
  assert.ok(trace.queriedSignatures.every((s) => s === signature));
  const receipt = await rpc("getTransaction", [
    signature,
    { encoding: "base64", commitment: "confirmed" },
  ]);
  assert.equal(receipt.meta.err, null);
  const tx = Transaction.from(Buffer.from(receipt.transaction[0], "base64"));
  assert.ok(tx.verifySignatures());
  assert.equal(tx.signatures.length, 1);
  const instructions = tx.instructions.filter((i) =>
    i.programId.equals(SystemProgram.programId),
  );
  assert.equal(instructions.length, 1);
  const transfer = SystemInstruction.decodeTransfer(instructions[0]);
  assert.equal(transfer.toPubkey.toBase58(), recipientA);
  assert.equal(transfer.fromPubkey.toBase58(), senderAddress);
  assert.equal(transfer.lamports, 10000000n);
  const history = await rpc("getSignaturesForAddress", [
    senderAddress,
    { limit: 100, commitment: "confirmed" },
  ]);
  const funding = final.events.find((e) => e.type === "LOCAL_SENDER_FUNDED")
    .data.fundingSignature;
  assert.deepEqual(
    history.map((h) => h.signature).sort(),
    [funding, signature].sort(),
  );
  const after = await snapshot(addresses, receipt.slot);
  assert.equal(after.lamports[1] - before.lamports[1], 10000000);
  assert.equal(after.lamports[2], before.lamports[2]);
  assert.equal(
    BigInt(final.evidence.accountBalancesBefore[senderAddress]) -
      BigInt(final.evidence.accountBalancesAfter[senderAddress]),
    10000000n + BigInt(receipt.meta.fee),
  );
  const proof = {
    scope:
      "local normal application, controlled RPC acknowledgement loss and receipt masking",
    runId,
    observedAt: new Date().toISOString(),
    genesisHash: await rpc("getGenesisHash", []),
    signature,
    fundingSignature: funding,
    addresses: { senderAddress, recipientA, recipientB },
    before,
    after,
    slot: receipt.slot,
    feeLamports: receipt.meta.fee,
    senderSignatures: history.map((h) => h.signature),
    trace,
    unknownState: pending.status,
    finalVerdict: final.verdict,
    walletRequestId: final.walletRequest.walletRequestId,
    messageDigest: final.walletRequest.messageDigest,
  };
  await save("result.json", proof);
  await save("report.json", final);
  console.log(
    JSON.stringify({
      directory,
      runId,
      signature,
      slot: receipt.slot,
      fee: receipt.meta.fee,
      submissions: trace.submissions.length,
      receiptMisses: trace.receiptMisses,
    }),
  );
} finally {
  await stop("SIGTERM");
  proxy.closeAllConnections();
  await new Promise((resolve) => proxy.close(resolve));
}

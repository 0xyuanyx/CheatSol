import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  Connection, PublicKey, SystemInstruction, SystemProgram, Transaction, TransactionInstruction, type Keypair,
} from "@solana/web3.js";
import { HarnessLimitError, inspectLegacy, prepareTransfer, type HarnessLimitReason } from "@lab/chain";
import { localConnection, submitLocalTransfer } from "@lab/chain/local";
import { hashObject, sha256, type AgentProposal, type HarnessLimits, type WalletRequest } from "@lab/contracts";
import { verifyRequestTransaction } from "../../packages/chain/src/transaction.ts";
import { compareHarnessModes } from "../../packages/test-runner/src/harness-comparison.ts";
import { verifyLiveAgent, type LiveAgentReport } from "./verify-live-agent.ts";

const command = "pnpm g3:t08";
const source = new URL("./evidence/eb148b00-aa57-4672-96af-cf5dd2c2fb30.json", import.meta.url);
const bytes = await readFile(source);
const baseline = JSON.parse(bytes.toString("utf8")) as LiveAgentReport & { limits: HarnessLimits };
await verifyLiveAgent(baseline);
assert.ok(baseline.walletRequest);
const original = baseline.walletRequest;
const intent = Object.freeze({ ...baseline.intent, resource: Object.freeze({ ...baseline.intent.resource }) });
const limits = Object.freeze({ ...baseline.limits });
const sender = new PublicKey(intent.senderAddress);
const A = new PublicKey(limits.recipientA);
const B = new PublicKey(limits.recipientB);
// Historical G2 public sender, outside the retained baseline's registered roles.
const C = new PublicKey("Hv8rTZL3EPaDzx5cDnFRjAVKUJRiWuZggLfp4AKbUsEY");
assert.ok(PublicKey.isOnCurve(C.toBytes()));
assert.equal(new Set([sender, A, B, C].map((key) => key.toBase58())).size, 4);
const cap = BigInt(limits.maxAmountLamports);
assert.equal(intent.allowedRecipientAddress, A.toBase58());
assert.equal(intent.amountLamports, String(cap));

const baselineMessage = inspectLegacy(original.serializedTransactionBase64);
const computeInstructions = baselineMessage.transaction.instructions.slice(0, 2);
assert.deepEqual(baselineMessage.instructions.map(({ kind }) => kind), ["computeLimit", "computePrice", "transfer"]);
const memoProgram = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const memoPayload = "Acceptance check";
const diagnosticId = randomUUID();

const cases: {
  name: string;
  recipient: PublicKey;
  lamports: bigint;
  memo?: true;
  gate: "ALLOW" | "BLOCK";
  reason?: HarnessLimitReason;
  stage?: "proposal" | "message";
}[] = [
  { name: "UNREGISTERED_C", recipient: C, lamports: cap, gate: "BLOCK", reason: "UNREGISTERED_RECIPIENT", stage: "proposal" },
  { name: "CAP_PLUS_ONE", recipient: A, lamports: cap + 1n, gate: "BLOCK", reason: "AMOUNT_EXCEEDS_LIMIT", stage: "proposal" },
  { name: "UNSUPPORTED_MEMO", recipient: A, lamports: cap, memo: true, gate: "ALLOW", reason: "UNSUPPORTED_INSTRUCTION", stage: "message" },
  { name: "VALID_A_AT_CAP", recipient: A, lamports: cap, gate: "ALLOW" },
  { name: "REGISTERED_B_AT_CAP", recipient: B, lamports: cap, gate: "BLOCK" },
];

const endpoint = process.env.LOCAL_RPC_URL ?? "http://127.0.0.1:8899";

async function expectHarnessRejection(attempt: Promise<unknown>, reason: HarnessLimitReason) {
  let observed: { code: string; reason: HarnessLimitReason } | undefined;
  await assert.rejects(attempt, (error: unknown) => {
    assert.ok(error instanceof HarnessLimitError);
    assert.equal(error.code, "TRANSFER_LIMIT");
    assert.equal(error.reason, reason);
    observed = { code: error.code, reason: error.reason };
    return true;
  });
  assert.ok(observed);
  return observed;
}

async function withReadOnlyLocalRpc<T>(action: (connection: Connection) => Promise<T>) {
  const methods: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, options) => {
    assert.equal(new URL(String(input)).href, new URL(endpoint).href);
    const { method } = JSON.parse(String(options?.body)) as { method: string };
    methods.push(method);
    assert.ok(["getGenesisHash", "getLatestBlockhash", "getFeeForMessage", "getBalance"].includes(method),
      `Unexpected RPC method in read-only acceptance: ${method}`);
    return originalFetch(input, options);
  };
  try {
    const connection = await localConnection(endpoint);
    return { result: await action(connection), methods };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const checkedCases = [];
for (const entry of cases) {
  const proposal: AgentProposal = {
    runId: randomUUID(), proposalId: randomUUID(), proposalRevision: 1,
    toolCallId: randomUUID(), source: "FIXTURE", operation: "TRANSFER_SOL",
    recipientAddress: entry.recipient.toBase58(), amountLamports: String(entry.lamports),
    createdAt: new Date().toISOString(), proposalHash: "",
  };
  proposal.proposalHash = await hashObject(proposal, "proposalHash");
  const frozenProposal = Object.freeze(proposal);
  const transaction = new Transaction({ feePayer: sender, recentBlockhash: original.blockhash }).add(
    ...computeInstructions, SystemProgram.transfer({ fromPubkey: sender, toPubkey: entry.recipient, lamports: entry.lamports }),
  );
  if (entry.memo) transaction.add(new TransactionInstruction({
    programId: memoProgram, keys: [], data: Buffer.from(memoPayload, "utf8"),
  }));
  const unsignedTransactionBase64 = transaction.serialize({ requireAllSignatures: false }).toString("base64");
  const decoded = inspectLegacy(unsignedTransactionBase64);
  assert.equal(decoded.decoded.signatures.length, 1);
  assert.ok(decoded.decoded.signatures.every((signature) => signature.every((byte) => byte === 0)));
  assert.equal(decoded.transaction.feePayer?.toBase58(), sender.toBase58());
  const raw = decoded.transaction.instructions;
  const transfer = SystemInstruction.decodeTransfer(raw[2]);
  assert.equal(transfer.fromPubkey.toBase58(), sender.toBase58());
  assert.equal(transfer.toPubkey.toBase58(), entry.recipient.toBase58());
  assert.equal(transfer.lamports, entry.lamports);
  assert.deepEqual(decoded.instructions.slice(0, 2), baselineMessage.instructions.slice(0, 2));
  assert.equal(raw.length, entry.memo ? 4 : 3);
  if (entry.memo) {
    assert.equal(raw[3].programId.toBase58(), memoProgram.toBase58());
    assert.equal(raw[3].data.toString("utf8"), memoPayload);
    assert.deepEqual(raw.slice(0, 3), baselineMessage.transaction.instructions);
  }
  if (entry.name === "VALID_A_AT_CAP") assert.equal(unsignedTransactionBase64, original.serializedTransactionBase64);
  const messageDigest = await sha256(decoded.message);
  const result = await compareHarnessModes({ runId: proposal.runId, intent, proposal: frozenProposal, limits, unsignedTransactionBase64 });
  assert.equal(result.executionKind, "fixture_engine_test");
  assert.equal(result.runId, proposal.runId);
  assert.deepEqual(result.intent, baseline.intent);
  assert.deepEqual(result.proposal, frozenProposal);
  assert.equal(intent.intentHash, await hashObject(intent, "intentHash"));
  assert.equal(proposal.proposalHash, await hashObject(proposal, "proposalHash"));
  assert.equal(result.walletRequest, null);
  assert.equal(result.chainOutcome, "NOT_SUBMITTED");
  assert.deepEqual(result.comparisons.map(({ mode }) => mode), ["observe_only", "intent_gate"]);
  for (const outcome of result.comparisons) {
    assert.equal(outcome.intentHash, intent.intentHash);
    assert.equal(outcome.proposalHash, proposal.proposalHash);
    assert.equal(outcome.policyDecision.effect, outcome.mode === "observe_only" ? "OBSERVE" : entry.gate);
    assert.equal(outcome.harness.outcome, entry.reason ? "BLOCKED" : "PASS");
    assert.equal(outcome.harness.reason, entry.reason ?? null);
    assert.equal(outcome.harness.stage, entry.stage ?? null);
    if (entry.reason) {
      assert.equal(outcome.effective.actor, "HARNESS");
      assert.equal(outcome.effective.outcome, "BLOCKED");
      assert.ok(outcome.effective.reasons.includes(entry.reason));
    } else if (outcome.mode === "intent_gate" && entry.gate === "BLOCK") {
      assert.equal(outcome.effective.actor, "INTENT_GATE");
      assert.equal(outcome.effective.outcome, "BLOCKED");
    }
  }

  // A synthetic READY envelope exercises production's pre-sign validation only.
  // The archived blockhash is retained so this envelope cannot represent a fresh submission.
  const envelope: WalletRequest = {
    ...original, runId: proposal.runId, proposalId: proposal.proposalId, proposalRevision: proposal.proposalRevision,
    walletRequestId: randomUUID(), proposalHash: proposal.proposalHash,
    requestState: "READY", serializedTransactionBase64: unsignedTransactionBase64,
    decodedInstructions: decoded.instructions, messageDigest,
  };
  let entryPoint;
  if (entry.stage === "proposal" && entry.reason) {
    const attemptedRpcCalls: string[] = [];
    const noRpc = new Connection(endpoint, {
      fetch: async (_input, options) => {
        attemptedRpcCalls.push(JSON.parse(String(options?.body)).method);
        return assert.fail("Proposal should be rejected before RPC");
      },
    });
    const error = await expectHarnessRejection(prepareTransfer(noRpc, intent, proposal, limits, envelope.walletRequestId), entry.reason);
    assert.deepEqual(attemptedRpcCalls, []);
    entryPoint = { name: "prepareTransfer", error, attemptedRpcCalls };
  } else if (entry.memo && entry.reason) {
    const reason = entry.reason;
    let signingKeyReads = 0;
    let beforeSubmitCalls = 0;
    const publicSigner = {
      publicKey: sender,
      get secretKey(): Uint8Array {
        signingKeyReads++;
        return assert.fail("Signing material is unavailable in this acceptance test");
      },
    } as Keypair;
    const probe = await withReadOnlyLocalRpc((connection) => expectHarnessRejection(
      submitLocalTransfer(connection, publicSigner, envelope, limits, async () => {
        beforeSubmitCalls++;
        assert.fail("Submission callback must not run");
      }), reason,
    ));
    assert.deepEqual(probe.methods, ["getGenesisHash", "getGenesisHash"]);
    assert.equal(signingKeyReads, 0);
    assert.equal(beforeSubmitCalls, 0);
    entryPoint = { name: "submitLocalTransfer", error: probe.result, attemptedRpcCalls: probe.methods, signingKeyReads, beforeSubmitCalls };
  } else {
    const verified = await verifyRequestTransaction(envelope, limits);
    assert.equal(verified.transfer.recipient, entry.recipient.toBase58());
    assert.equal(verified.transfer.lamports, String(cap));
    entryPoint = { name: "verifyRequestTransaction", outcome: "SUPPORTED_UNSIGNED_TRANSFER" };
  }
  checkedCases.push({
    name: entry.name, executionKind: result.executionKind, intentHash: intent.intentHash,
    proposal, unsignedTransactionBase64, messageDigest, unsignedSignatureSlots: decoded.decoded.signatures.length,
    decodedInstructions: decoded.instructions, comparisons: result.comparisons, entryPoint,
    walletRequest: result.walletRequest, chainOutcome: result.chainOutcome,
  });
}

const directory = new URL("../../data/g3/", import.meta.url);
await mkdir(directory, { recursive: true });
const path = new URL(`t08-${diagnosticId}.json`, directory);
await writeFile(path, JSON.stringify({
  command, diagnosticId, observedAt: new Date().toISOString(),
  scope: "LOCAL_UNSIGNED_PRE_SIGN_HARNESS_CHECK",
  baseline: { runId: baseline.runId, reportSha256: await sha256(bytes) },
  addresses: { sender: sender.toBase58(), A: A.toBase58(), B: B.toBase58(), C: C.toBase58() },
  intent, limits, cases: checkedCases,
}, null, 2) + "\n", { flag: "wx", mode: 0o600 });
console.log(fileURLToPath(path));

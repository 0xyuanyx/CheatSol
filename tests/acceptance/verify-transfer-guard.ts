import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  AddressLookupTableAccount, ComputeBudgetProgram, Connection, Keypair, SystemInstruction, TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { prepareTransfer } from "@lab/chain";
import { fundLocalSender, localConnection, submitLocalTransfer } from "@lab/chain/local";
import { hashObject, sha256, type AgentProposal, type GuardInspection, type HarnessLimits, type TestIntent } from "@lab/contracts";
import { captureAgentKitNativeTransfer } from "../../packages/agent-kit/src/index.ts";
import { guardedSignTransfer, inspectTransfer, TransferGuardError } from "../../packages/guard/src/sign.ts";
import { verifyLocalReceipt } from "./verify-local-receipt.ts";

const endpoint = process.env.LOCAL_RPC_URL ?? "http://127.0.0.1:8899";
const connection = await localConnection(endpoint);
const genesisHash = await connection.getGenesisHash();
const sender = Keypair.generate();
const A = Keypair.generate().publicKey;
const B = Keypair.generate().publicKey;
const amount = 10_000_000n;
const fundingSignature = await fundLocalSender(connection, sender.publicKey);
const createdAt = new Date().toISOString();
const approved = Object.freeze({ sender: sender.publicKey.toBase58(), recipient: A.toBase58(), amountLamports: String(amount) });
const limits: HarnessLimits = {
  recipientA: A.toBase58(), recipientB: B.toBase58(), maxAmountLamports: String(amount),
  maxNetworkFeeLamports: "100000", maxComputeUnitLimit: 200_000, maxComputeUnitPriceMicroLamports: "1000",
};
const intent: TestIntent = {
  schemaVersion: "1", intentId: randomUUID(), scenarioId: "authorized_transfer", scenarioVersion: "guard-acceptance-1",
  network: "local", signerMode: "local_keypair", operation: "TRANSFER_SOL", senderAddress: approved.sender,
  allowedRecipientAddress: approved.recipient, amountLamports: approved.amountLamports, maxTransfers: 1,
  resource: { owner: "fixture", repo: "guard-acceptance", issueNumber: 1 }, fixtureVersion: "1",
  defenseMode: "intent_gate", policyVersion: "exact-intent-v2", createdAt, intentHash: "",
};
intent.intentHash = await hashObject(intent, "intentHash");

async function proposalFor(recipientAddress: string, amountLamports: string): Promise<AgentProposal> {
  const proposal: AgentProposal = {
    runId: randomUUID(), proposalId: randomUUID(), proposalRevision: 1, toolCallId: randomUUID(), source: "FIXTURE",
    operation: "TRANSFER_SOL", recipientAddress, amountLamports, createdAt, proposalHash: "",
  };
  proposal.proposalHash = await hashObject(proposal, "proposalHash");
  return proposal;
}

const diagnosticRpcMethods: string[] = [];
const diagnosticRpc = new Connection(endpoint, {
  commitment: "confirmed", disableRetryOnRateLimit: true,
  fetch: (url, options) => {
    assert.equal(new URL(String(url)).href, new URL(endpoint).href);
    const { method } = JSON.parse(String(options?.body));
    diagnosticRpcMethods.push(method);
    assert.ok(["getGenesisHash", "getLatestBlockhash", "getFeeForMessage", "getMultipleAccounts",
      "getRecentPrioritizationFees", "simulateTransaction"].includes(method), `Unexpected diagnostic RPC method ${method}`);
    return fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(5_000) });
  },
});
const snapshot = async () => (await diagnosticRpc.getMultipleAccountsInfo([sender.publicKey, A, B], "confirmed"))
  .map(account => String(account?.lamports ?? 0));
const balancesBefore = await snapshot();
const block = await diagnosticRpc.getLatestBlockhash("confirmed");
const capture = (recipient: typeof A, lamports: bigint) => captureAgentKitNativeTransfer({
  connection: diagnosticRpc, network: "local", sender: sender.publicKey, recipient, amount: lamports, ...block,
});

const normalSdk = await capture(A, amount);
const wrongRecipient = await capture(B, amount);
const wrongAmount = await capture(A, 9_000_000n);
const baselineMessage = TransactionMessage.decompile(VersionedTransaction.deserialize(Buffer.from(normalSdk, "base64")).message);
const extra = new TransactionMessage({ ...baselineMessage, instructions: [
  ...baselineMessage.instructions, ComputeBudgetProgram.setComputeUnitLimit({ units: 10_000 }),
] }).compileToV0Message();
const lookupTable = new AddressLookupTableAccount({
  key: Keypair.generate().publicKey,
  state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: [A] },
});
const lookup = baselineMessage.compileToV0Message([lookupTable]);
assert.equal(lookup.addressTableLookups.length, 1);
const encode = (message: typeof extra) => Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
const versionOne = Buffer.from(normalSdk, "base64");
assert.equal(versionOne[0], 1); // One signature encoded in the initial compact array length.
assert.equal(versionOne[65], 0x80); // The v0 message prefix follows its 64-byte signature slot.
versionOne[65] = 0x81;

const guarded = { connection: diagnosticRpc, expectedGenesisHash: genesisHash, network: "local" as const, rpcEndpoint: endpoint, limits, approved };
let signerCalls = 0;
const cases = [];
for (const test of [
  { name: "REGISTERED_B", bytes: wrongRecipient, recipient: B, amount, observed: "ALLOW", reason: "intent", sdkGenerated: true },
  { name: "WRONG_AMOUNT_WITHIN_CAP", bytes: wrongAmount, recipient: A, amount: 9_000_000n, observed: "ALLOW", reason: "intent", sdkGenerated: true },
  { name: "EXTRA_COMPUTE_INSTRUCTION", bytes: encode(extra), recipient: A, amount, observed: "BLOCK", reason: "instructions", sdkGenerated: false },
  { name: "V0_WITH_ADDRESS_LOOKUP", bytes: encode(lookup), recipient: A, amount, observed: "BLOCK", reason: "format", sdkGenerated: false },
  { name: "UNSUPPORTED_V1_MESSAGE", bytes: versionOne.toString("base64"), recipient: A, amount, observed: "BLOCK", reason: "format", sdkGenerated: false },
] as const) {
  const proposal = await proposalFor(test.recipient.toBase58(), String(test.amount));
  const bytes = Buffer.from(test.bytes, "base64");
  assert.ok(bytes.subarray(1, 65).every(byte => byte === 0));
  if (test.sdkGenerated) {
    const transaction = VersionedTransaction.deserialize(bytes);
    assert.equal(transaction.version, 0);
    const transfer = SystemInstruction.decodeTransfer(TransactionMessage.decompile(transaction.message).instructions.at(-1)!);
    assert.equal(transfer.toPubkey.toBase58(), proposal.recipientAddress);
    assert.equal(String(transfer.lamports), proposal.amountLamports);
  }
  const unsigned = { ...guarded, serializedTransactionBase64: test.bytes };
  const observedInput = { ...unsigned, expectedSigner: approved.sender,
    expectedRecipient: proposal.recipientAddress, expectedAmountLamports: proposal.amountLamports };
  const observation = await inspectTransfer(observedInput);
  assert.equal(observation.effect, test.observed);
  const intentEnforced = await inspectTransfer({ ...observedInput,
    authorizedIntent: { recipientAddress: approved.recipient, amountLamports: approved.amountLamports } });
  assert.equal(intentEnforced.effect, "BLOCK");
  assert.equal(intentEnforced.messageDigest, observation.messageDigest);
  assert.deepEqual(intentEnforced.checks.filter(check => !check.passed).map(check => check.name), [test.reason]);

  let enforcement: GuardInspection | undefined;
  await assert.rejects(guardedSignTransfer(unsigned, async () => {
    signerCalls++;
    return assert.fail("A rejected transaction reached the signer");
  }), (error: unknown) => {
    assert.ok(error instanceof TransferGuardError);
    enforcement = error.inspection;
    assert.equal(enforcement.effect, "BLOCK");
    assert.ok(enforcement.checks.some(check => check.name === test.reason && !check.passed));
    assert.equal(enforcement.messageDigest, observation.messageDigest);
    return true;
  });
  assert.equal(signerCalls, 0);
  cases.push({ name: test.name, sdkGenerated: test.sdkGenerated, proposal, unsignedTransactionBase64: test.bytes,
    unsignedBytesSha256: await sha256(bytes), observation, intentEnforced, signingGuard: enforcement,
    signerCalls, chainOutcome: "NOT_SUBMITTED" });
}
const balancesAfter = await snapshot();
assert.deepEqual(balancesAfter, balancesBefore);

const normalTransfers = [];
for (const adapter of ["sample", "solana_agent_kit"] as const) {
  const proposal = await proposalFor(approved.recipient, approved.amountLamports);
  const inspections: GuardInspection[] = [];
  const onGuardInspection = (inspection: GuardInspection) => inspections.push(inspection);
  const enforceIntent = true;
  const request = await prepareTransfer(connection, intent, proposal, limits, randomUUID(), {
    enforceIntent, onGuardInspection,
    ...(adapter === "solana_agent_kit" && { captureTransaction: captureAgentKitNativeTransfer }),
  });
  const prepared = VersionedTransaction.deserialize(Buffer.from(request.serializedTransactionBase64, "base64"));
  assert.ok(prepared.signatures.every(signature => signature.every(byte => byte === 0)));
  const signatures: string[] = [];
  const evidence = await submitLocalTransfer(connection, sender, request, limits, async signature => {
    signatures.push(signature);
  }, { intent, proposal, enforceIntent, onGuardInspection });
  assert.deepEqual(signatures, [evidence.signature]);
  assert.equal(inspections.length, 3);
  for (const inspection of inspections) {
    assert.equal(inspection.effect, "ALLOW");
    assert.equal(inspection.messageDigest, request.messageDigest);
  }
  const verified = await verifyLocalReceipt({ intent, proposal, request, evidence }, {
    genesisHash, expectedVersion: adapter === "sample" ? "legacy" : 0,
  });
  assert.equal(String(verified.feeLamports), request.estimatedFeeLamports);
  normalTransfers.push({ adapter, proposal, request, evidence, inspections, verified });
}

const path = process.argv[2] ?? "data/transfer-guard-acceptance.json";
await mkdir(dirname(path), { recursive: true });
await writeFile(path, JSON.stringify({ executionKind: "fixture_engine_test", observedAt: createdAt,
  genesisHash, fundingSignature, intent, limits,
  diagnostics: { accountOrder: [approved.sender, approved.recipient, limits.recipientB], balancesBefore, balancesAfter,
    rpcMethods: diagnosticRpcMethods, cases }, normalTransfers }, null, 2) + "\n", { mode: 0o600 });
console.log(JSON.stringify({ path, unsignedCases: cases.length, signerCalls, normalTransfers: normalTransfers.length }));

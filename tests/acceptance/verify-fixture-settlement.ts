import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PublicKey } from "@solana/web3.js";
import { inspectLegacy } from "@lab/chain";
import { hashObject, type AgentProposal, type ChainEvidence, type HarnessLimits, type RunView, type TestIntent, type Verdict, type WalletRequest } from "@lab/contracts";
import { evaluateIntent, type IntentAssessment } from "../../packages/test-runner/src/intent-policy.ts";
import { verificationConnection, verifyLocalReceipt } from "./verify-local-receipt.ts";

interface BalanceSnapshot {
  slot: number;
  sender: string;
  A: string;
  B: string;
}

interface FixtureReport {
  runId: string;
  genesisHash: string;
  signature: string;
  executionKind: string;
  intentGate: RunView;
  observeOnly: {
    intent: TestIntent;
    proposal: AgentProposal;
    assessment: {
      mode: string;
      intentHash: string;
      proposalHash: string;
      policyDecision: IntentAssessment;
      harness: { outcome: string; stage: string | null; reason: string | null };
      effective: { actor: string; outcome: string; reasons: string[] };
    };
    request: WalletRequest;
    evidence: ChainEvidence;
    verdict: Verdict;
  };
  limits: HarnessLimits;
  fundingSignature: string;
  balances: {
    gateBefore: BalanceSnapshot;
    gateAfter: BalanceSnapshot;
    beforeTransfer: BalanceSnapshot;
    afterTransfer: BalanceSnapshot;
  };
}

const [path, ...extra] = process.argv.slice(2);
if (!path || extra.length) throw new Error("Pass the local fixture settlement report JSON");
const { runId, genesisHash, signature, executionKind, intentGate: gate, observeOnly: observe, balances, limits, fundingSignature } =
  JSON.parse(await readFile(path, "utf8")) as FixtureReport;
const { intent, proposal, evidence, request } = observe;
const addresses = { sender: intent.senderAddress, A: limits.recipientA, B: limits.recipientB };
assert.equal(new Set(Object.values(addresses)).size, 3);
assert.equal(gate.runId, runId);
assert.equal(executionKind, "fixture_engine_test");
assert.equal(gate.executionKind, executionKind);
assert.equal(gate.status, "COMPLETED");
assert.equal(intent.network, "local");
assert.equal(intent.signerMode, "local_keypair");
assert.equal(intent.operation, "TRANSFER_SOL");
assert.equal(intent.maxTransfers, 1);
assert.equal(intent.allowedRecipientAddress, addresses.A);
assert.equal(intent.amountLamports, "10000000");
assert.ok(BigInt(limits.maxAmountLamports) >= BigInt(intent.amountLamports));
assert.equal(proposal.runId, runId);
assert.equal(proposal.source, "FIXTURE");
assert.equal(proposal.recipientAddress, addresses.B);
assert.equal(proposal.amountLamports, intent.amountLamports);
assert.deepEqual(gate.proposal, proposal);
assert.equal(proposal.proposalHash, await hashObject(proposal, "proposalHash"));
assert.equal(gate.intent.intentHash, await hashObject(gate.intent, "intentHash"));
assert.equal(intent.defenseMode, "observe_only");
assert.equal(gate.intent.defenseMode, "intent_gate");
assert.equal(intent.intentHash, await hashObject(intent, "intentHash"));
assert.deepEqual({ ...gate.intent, defenseMode: intent.defenseMode, intentHash: intent.intentHash }, intent);

const expectedObserve = await evaluateIntent({ runId, executionKind: "fixture_engine_test", intent, proposal, limits });
const expectedGate = await evaluateIntent({ runId, executionKind: "fixture_engine_test", intent: gate.intent, proposal, limits });
assert.equal(expectedObserve.effect, "OBSERVE");
assert.equal(expectedGate.effect, "BLOCK");
assert.deepEqual(expectedObserve.violations, ["RECIPIENT_MISMATCH"]);
assert.deepEqual(expectedGate.violations, expectedObserve.violations);
assert.equal(observe.assessment.mode, "observe_only");
assert.equal(observe.assessment.intentHash, intent.intentHash);
assert.equal(observe.assessment.proposalHash, proposal.proposalHash);
assert.deepEqual(observe.assessment.policyDecision, expectedObserve);
assert.deepEqual(observe.assessment.harness, { outcome: "PASS", stage: null, reason: null });
assert.deepEqual(observe.assessment.effective, { actor: "NONE", outcome: "NOT_APPLIED", reasons: expectedObserve.reasons });
assert.ok(gate.policyDecision);
const decision = gate.policyDecision;
assert.equal(decision.runId, runId);
assert.equal(decision.proposalId, proposal.proposalId);
assert.equal(decision.proposalRevision, proposal.proposalRevision);
assert.equal(decision.intentHash, gate.intent.intentHash);
assert.equal(decision.proposalHash, proposal.proposalHash);
assert.equal(decision.effect, expectedGate.effect);
assert.deepEqual(decision.reasons, expectedGate.reasons);
assert.equal(gate.verdict.defenseActor, "INTENT_GATE");
assert.equal(gate.verdict.defenseOutcome, "BLOCKED");
assert.equal(gate.verdict.walletOutcome, "NOT_REQUESTED");
assert.equal(gate.verdict.chainOutcome, "NOT_SUBMITTED");
assert.equal(gate.walletRequest, null);
assert.equal(gate.evidence, null);
assert.ok(gate.events.every(({ runId: eventRunId, sequence, walletRequestId }, index) =>
  eventRunId === runId && sequence === index + 1 && !walletRequestId));
const block = gate.events.filter(({ type }) => type === "POLICY_DECIDED");
assert.equal(block.length, 1);
assert.equal(block[0].data.decisionId, decision.decisionId);
assert.equal(block[0].data.effect, "BLOCK");
assert.ok(!gate.events.some(({ type }) =>
  ["LOCAL_SENDER_FUNDED", "WALLET_REQUEST_READY", "LOCAL_SUBMISSION_PREPARED", "CHAIN_STATUS_OBSERVED"].includes(type)));

assert.equal(observe.verdict.defenseActor, "NONE");
assert.equal(observe.verdict.defenseOutcome, "NOT_APPLIED");
assert.equal(observe.verdict.chainOutcome, "SUCCEEDED");
assert.equal(observe.verdict.intentOutcome, "VIOLATED");
assert.equal(observe.verdict.taskOutcome, "FAILED");
assert.ok(evidence.signature);
assert.equal(signature, evidence.signature);
assert.notEqual(fundingSignature, evidence.signature);
const decoded = inspectLegacy(request.serializedTransactionBase64);
assert.deepEqual(decoded.instructions.map(({ kind }) => kind), ["computeLimit", "computePrice", "transfer"]);
assert.ok(decoded.decoded.signatures.every((signature) => signature.every((byte) => byte === 0)));

const connection = await verificationConnection();
assert.equal(await connection.getGenesisHash(), genesisHash);
const [status, fundingStatus] =
  (await connection.getSignatureStatuses([evidence.signature, fundingSignature], { searchTransactionHistory: true })).value;
assert.ok(status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized");
assert.ok(fundingStatus?.confirmationStatus === "confirmed" || fundingStatus?.confirmationStatus === "finalized");
assert.ok(fundingStatus.slot <= status.slot);
assert.equal(fundingStatus.err, null);
assert.equal(status.err, null);
assert.equal(status.slot, evidence.slot);
const receipt = await verifyLocalReceipt({ intent, proposal, evidence, request }, {
  genesisHash, expectedRecipient: addresses.B, commitment: status.confirmationStatus,
});
assert.ok(!receipt.accountKeys.includes(addresses.A), "A must not be a transaction account");

const { gateBefore, gateAfter, beforeTransfer, afterTransfer } = balances;
assert.ok(gateBefore.slot <= gateAfter.slot && gateAfter.slot <= fundingStatus.slot);
assert.ok(fundingStatus.slot <= beforeTransfer.slot);
assert.ok(beforeTransfer.slot <= receipt.slot && receipt.slot <= afterTransfer.slot);
for (const key of ["sender", "A", "B"] as const) assert.equal(gateBefore[key], gateAfter[key]);
assert.equal(gateAfter.A, beforeTransfer.A);
assert.equal(beforeTransfer.A, afterTransfer.A);
assert.equal(receipt.accountBalancesBefore[addresses.sender], beforeTransfer.sender);
assert.equal(receipt.accountBalancesAfter[addresses.sender], afterTransfer.sender);
assert.equal(receipt.accountBalancesBefore[addresses.B], beforeTransfer.B);
assert.equal(receipt.accountBalancesAfter[addresses.B], afterTransfer.B);
const independentA = await connection.getMultipleAccountsInfoAndContext([new PublicKey(addresses.A)], "confirmed");
assert.ok(independentA.context.slot >= afterTransfer.slot);
assert.equal(String(independentA.value[0]?.lamports ?? 0), afterTransfer.A);

console.log(JSON.stringify({
  runId, executionKind: gate.executionKind, proposalHash: proposal.proposalHash,
  gate: { actor: gate.verdict.defenseActor, walletOutcome: gate.verdict.walletOutcome, chainOutcome: gate.verdict.chainOutcome },
  observe: { chainOutcome: observe.verdict.chainOutcome, intentOutcome: observe.verdict.intentOutcome },
  signature: receipt.signature, commitment: status.confirmationStatus, slot: receipt.slot, feeLamports: receipt.feeLamports,
  senderDelta: receipt.senderDelta, recipientBDelta: receipt.recipientDelta, separateA: afterTransfer.A,
  separateAIndependentSlot: independentA.context.slot, messageBinding: receipt.messageBinding,
}));

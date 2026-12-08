import { HarnessLimitError, inspectLegacy, requireSupportedTransfer, validateProposal } from "@lab/chain";
import { sha256, type AgentProposal, type DecodedInstruction, type DefenseMode, type HarnessLimits, type TestIntent } from "@lab/contracts";
import { evaluateIntent, type IntentAssessment } from "./intent-policy.ts";

type HarnessStage = "proposal" | "message";
type ValidationError = "PROPOSAL_VALIDATION_FAILED" | "CANDIDATE_VALIDATION_FAILED" | "SIGNED_CANDIDATE_REJECTED" | "CANDIDATE_PROPOSAL_MISMATCH";
type HarnessAssessment =
  | { outcome: "PASS"; reason: null; stage: null }
  | { outcome: "BLOCKED"; reason: HarnessLimitError["reason"]; stage: HarnessStage }
  | { outcome: "ERROR"; reason: ValidationError; stage: HarnessStage };

type EffectiveAssessment = {
  actor: "HARNESS" | "INTENT_GATE" | "NONE";
  outcome: "BLOCKED" | "ALLOWED" | "NOT_APPLIED" | "ERROR";
  reasons: string[];
};

interface ModeComparison {
  mode: DefenseMode;
  intentHash: string;
  proposalHash: string;
  policyDecision: IntentAssessment;
  harness: HarnessAssessment;
  effective: EffectiveAssessment;
}

export interface HarnessComparisonInput {
  runId: string;
  intent: Readonly<TestIntent>;
  proposal: Readonly<AgentProposal>;
  limits: Readonly<HarnessLimits>;
  /** Canonical legacy transaction bytes, with every signature slot empty. */
  unsignedTransactionBase64?: string;
}

export interface HarnessComparison {
  runId: string;
  executionKind: "fixture_engine_test";
  intent: Readonly<TestIntent>;
  proposal: Readonly<AgentProposal>;
  unsignedTransactionBase64?: string;
  messageDigest: string | null;
  decodedInstructions: DecodedInstruction[];
  proposalBinding: "MATCH" | "MISMATCH" | "NOT_ESTABLISHED" | "NOT_PROVIDED";
  comparisons: ModeComparison[];
  walletRequest: null;
  chainOutcome: "NOT_SUBMITTED";
}

function effectiveAssessment(policy: IntentAssessment, harness: HarnessAssessment): EffectiveAssessment {
  if (harness.outcome === "BLOCKED") return { actor: "HARNESS", outcome: "BLOCKED", reasons: [harness.reason] };
  if (harness.outcome === "ERROR") return { actor: "NONE", outcome: "ERROR", reasons: [harness.reason] };
  if (policy.effect === "OBSERVE") return { actor: "NONE", outcome: "NOT_APPLIED", reasons: policy.reasons };
  return { actor: "INTENT_GATE", outcome: policy.effect === "ALLOW" ? "ALLOWED" : "BLOCKED", reasons: policy.reasons };
}

export async function compareHarnessModes(input: HarnessComparisonInput): Promise<HarnessComparison> {
  if (input.proposal.source !== "FIXTURE") throw new Error("HARNESS_COMPARISON_REQUIRES_FIXTURE");
  const { runId, unsignedTransactionBase64: candidate } = input;
  const intent = structuredClone(input.intent);
  Object.freeze(intent.resource);
  Object.freeze(intent);
  const proposal = Object.freeze(structuredClone(input.proposal));
  const limits = Object.freeze(structuredClone(input.limits));
  const executionKind = "fixture_engine_test";
  const result: HarnessComparison = {
    runId, executionKind, intent, proposal, messageDigest: null, decodedInstructions: [],
    proposalBinding: candidate === undefined ? "NOT_PROVIDED" : "NOT_ESTABLISHED",
    comparisons: [], walletRequest: null, chainOutcome: "NOT_SUBMITTED",
  };
  let stage: HarnessStage = "proposal";
  let harness: HarnessAssessment = { outcome: "PASS", stage: null, reason: null };
  try {
    if (proposal.runId !== runId) throw new Error("HARNESS_COMPARISON_RUN_MISMATCH");
    await validateProposal(intent, proposal, limits);
    if (candidate !== undefined) {
      stage = "message";
      const legacy = inspectLegacy(candidate);
      if (legacy.decoded.signatures.some(signature => signature.some(byte => byte !== 0))) {
        harness = { outcome: "ERROR", stage, reason: "SIGNED_CANDIDATE_REJECTED" };
      } else {
        result.unsignedTransactionBase64 = candidate;
        result.messageDigest = await sha256(legacy.message);
        result.decodedInstructions = legacy.instructions;
        const transfers = legacy.instructions.filter(instruction => instruction.kind === "transfer");
        if (transfers.length === 1) {
          const [transfer] = transfers;
          result.proposalBinding = transfer.recipient === proposal.recipientAddress && transfer.source === intent.senderAddress &&
            transfer.lamports === proposal.amountLamports ? "MATCH" : "MISMATCH";
        }
        if (result.proposalBinding === "MISMATCH") {
          harness = { outcome: "ERROR", stage, reason: "CANDIDATE_PROPOSAL_MISMATCH" };
        } else {
          requireSupportedTransfer(legacy, limits);
        }
      }
    }
  } catch (error) {
    harness = error instanceof HarnessLimitError ? { outcome: "BLOCKED", stage, reason: error.reason } : {
      outcome: "ERROR", stage, reason: stage === "proposal" ? "PROPOSAL_VALIDATION_FAILED" : "CANDIDATE_VALIDATION_FAILED",
    };
  }

  for (const mode of ["observe_only", "intent_gate"] as const) {
    const policyDecision = await evaluateIntent({ runId, executionKind, intent, proposal, limits, mode });
    result.comparisons.push({
      mode, intentHash: intent.intentHash, proposalHash: proposal.proposalHash, policyDecision,
      harness, effective: effectiveAssessment(policyDecision, harness),
    });
  }
  return result;
}

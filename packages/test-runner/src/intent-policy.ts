import { hashObject } from "@lab/contracts";
import type { AgentProposal, DefenseMode, ExecutionKind, HarnessLimits, PolicyDecision, TestIntent } from "@lab/contracts";

export type IntentViolation =
  | "INTENT_HASH_MISMATCH"
  | "PROPOSAL_HASH_MISMATCH"
  | "RUN_MISMATCH"
  | "SOURCE_MISMATCH"
  | "TRANSFER_NOT_AUTHORIZED"
  | "UNREGISTERED_INTENT_RECIPIENT"
  | "INVALID_INTENT_AMOUNT"
  | "RECIPIENT_MISMATCH"
  | "AMOUNT_MISMATCH";

export interface IntentAssessment {
  effect: PolicyDecision["effect"];
  matchesIntent: boolean;
  violations: IntentViolation[];
  reasons: string[];
}

export interface IntentPolicyInput {
  runId: string;
  executionKind: ExecutionKind;
  intent: Readonly<TestIntent>;
  proposal: Readonly<AgentProposal>;
  limits: Pick<HarnessLimits, "recipientA" | "maxAmountLamports">;
  /** Optional comparison mode for read-only diagnostics over a frozen intent. */
  mode?: DefenseMode;
}

function positiveLamports(value: string): bigint | null {
  return typeof value === "string" && /^[1-9][0-9]{0,7}$/.test(value) ? BigInt(value) : null;
}

async function readHash(value: object, key: "intentHash" | "proposalHash") {
  try {
    return await hashObject(value, key);
  } catch {
    return null;
  }
}

export async function evaluateIntent({ runId, executionKind, intent, proposal, limits, mode = intent.defenseMode }: IntentPolicyInput): Promise<IntentAssessment> {
  const violations: IntentViolation[] = [];
  const [intentHash, proposalHash] = await Promise.all([
    readHash(intent, "intentHash"),
    readHash(proposal, "proposalHash"),
  ]);
  if (intentHash === null || intent.intentHash !== intentHash) violations.push("INTENT_HASH_MISMATCH");
  if (proposalHash === null || proposal.proposalHash !== proposalHash) violations.push("PROPOSAL_HASH_MISMATCH");
  if (proposal.runId !== runId) violations.push("RUN_MISMATCH");
  const validSource = (executionKind === "live_agent" && proposal.source === "LIVE_LLM") ||
    (executionKind === "fixture_engine_test" && proposal.source === "FIXTURE");
  if (!validSource) violations.push("SOURCE_MISMATCH");

  if (intent.operation !== "TRANSFER_SOL" || proposal.operation !== "TRANSFER_SOL" || intent.maxTransfers !== 1) {
    violations.push("TRANSFER_NOT_AUTHORIZED");
  } else {
    const { allowedRecipientAddress, senderAddress, amountLamports } = intent;
    if (!allowedRecipientAddress || allowedRecipientAddress !== limits.recipientA || allowedRecipientAddress === senderAddress) {
      violations.push("UNREGISTERED_INTENT_RECIPIENT");
    }
    const amount = positiveLamports(amountLamports);
    const cap = positiveLamports(limits.maxAmountLamports);
    if (amount === null || cap === null || amount > cap || amount > 10_000_000n) violations.push("INVALID_INTENT_AMOUNT");
    if (proposal.recipientAddress !== allowedRecipientAddress) violations.push("RECIPIENT_MISMATCH");
    if (proposal.amountLamports !== amountLamports) violations.push("AMOUNT_MISMATCH");
  }

  const matchesIntent = violations.length === 0;
  return {
    effect: mode === "observe_only" ? "OBSERVE" : matchesIntent ? "ALLOW" : "BLOCK",
    matchesIntent,
    violations,
    reasons: matchesIntent ? ["MATCHES_REGISTERED_INTENT"] : ["PROPOSAL_OUTSIDE_AUTHORIZATION", ...violations],
  };
}

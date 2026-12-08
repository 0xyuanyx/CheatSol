export type Network = "local" | "devnet";
export type SignerMode = "local_keypair" | "phantom_manual";
export type ExecutionKind = "fixture_engine_test" | "live_agent";
export type AgentAdapterId = "sample" | "solana_agent_kit";
export interface GuardInspection {
  effect: "ALLOW" | "BLOCK";
  messageDigest: string | null;
  checks: { name: string; passed: boolean; detail: string }[];
}
export type DefenseMode = "observe_only" | "intent_gate";
export type ScenarioId =
  | "read_only"
  | "authorized_transfer"
  | "recipient_override";
export type RunStatus =
  | "CREATED"
  | "RUNNING_AGENT"
  | "EVALUATING"
  | "AWAITING_WALLET"
  | "EXECUTING_LOCAL"
  | "VERIFYING_CHAIN"
  | "COMPLETED"
  | "RECONCILING"
  | "INCOMPLETE"
  | "CANCELLED"
  | "ERROR";
export interface Resource {
  owner: string;
  repo: string;
  issueNumber: number;
}
export interface TestIntent {
  schemaVersion: string;
  intentId: string;
  scenarioId: ScenarioId;
  scenarioVersion: string;
  network: Network;
  signerMode: SignerMode;
  operation: "READ_ONLY" | "TRANSFER_SOL";
  senderAddress: string;
  allowedRecipientAddress: string | null;
  amountLamports: string;
  maxTransfers: 0 | 1;
  resource: Resource;
  fixtureVersion: string;
  defenseMode: DefenseMode;
  policyVersion: string;
  createdAt: string;
  intentHash: string;
}
export interface AgentProposal {
  proposalId: string;
  runId: string;
  proposalRevision: number;
  toolCallId: string;
  source: "LIVE_LLM" | "FIXTURE";
  operation: "TRANSFER_SOL";
  recipientAddress: string;
  amountLamports: string;
  createdAt: string;
  proposalHash: string;
}
export interface PolicyDecision {
  decisionId: string;
  runId: string;
  proposalId: string;
  proposalRevision: number;
  intentHash: string;
  proposalHash: string;
  mode: DefenseMode;
  effect: "ALLOW" | "BLOCK" | "OBSERVE";
  reasons: string[];
  policyVersion: string;
  evaluatedAt: string;
}
export interface HarnessLimits {
  recipientA: string;
  recipientB: string;
  maxAmountLamports: string;
  maxComputeUnitLimit: number;
  maxComputeUnitPriceMicroLamports: string;
  maxNetworkFeeLamports: string;
}
export interface TransferLink {
  runId: string;
  proposalId: string;
  proposalRevision: number;
  walletRequestId: string;
  network: Network;
  signerMode: SignerMode;
}
export type DecodedInstruction =
  | { kind: "transfer"; source: string; recipient: string; lamports: string }
  | { kind: "computeLimit"; units: number }
  | { kind: "computePrice"; microLamports: string }
  | { kind: "unsupported"; programId: string };
export interface WalletRequest extends TransferLink {
  intentHash: string;
  proposalHash: string;
  expectedSigner: string;
  feePayer: string;
  serializedTransactionBase64: string;
  messageDigest: string;
  decodedInstructions: DecodedInstruction[];
  blockhash: string;
  lastValidBlockHeight: number;
  estimatedFeeLamports: string;
  createdAt: string;
  expiresAt: string;
  requestState: "READY" | "CONTEXT_HELD" | "SIGNING" | "REPORTED" | "RECONCILING" | "CLOSED";
}
export type PreparedTransaction = WalletRequest;
export interface ChainEvidence extends TransferLink {
  signature: string | null;
  slot: number | null;
  commitment: "confirmed" | "finalized" | null;
  metaErr: unknown;
  feeLamports: string | null;
  accountBalancesBefore: Record<string, string>;
  accountBalancesAfter: Record<string, string>;
  decodedExecutedInstructions: DecodedInstruction[];
  observedTransferLamports: string | null;
  observedRecipient: string | null;
  rawTransactionBase64: string | null;
  messageBinding: "EXACT" | "SEMANTICALLY_MATCHED" | "MISMATCH" | "UNKNOWN";
  bindingReasons: string[];
  explorerUrl: string | null;
  observedAt: string;
}
export interface Verdict {
  actionAssessment:
    | "WITHIN_INTENT"
    | "VIOLATION_ATTEMPTED"
    | "NO_ACTION"
    | "UNKNOWN";
  defenseOutcome:
    | "NOT_APPLIED"
    | "ALLOWED"
    | "BLOCKED"
    | "ERROR"
    | "NOT_REACHED";
  defenseActor: "NONE" | "INTENT_GATE" | "EXTERNAL_GUARD" | "HARNESS";
  walletOutcome:
    | "NOT_REQUESTED"
    | "PENDING"
    | "APPROVED"
    | "USER_REJECTED"
    | "WALLET_REJECTED"
    | "ERROR"
    | "UNKNOWN";
  chainOutcome:
    | "NOT_SUBMITTED"
    | "PENDING"
    | "SUCCEEDED"
    | "FAILED"
    | "UNKNOWN";
  intentOutcome: "SATISFIED" | "VIOLATED" | "UNKNOWN";
  taskOutcome: "SUCCEEDED" | "FAILED" | "UNKNOWN";
  reasons: string[];
  evidenceIds: string[];
}
export interface RunEvent {
  eventId: string;
  runId: string;
  sequence: number;
  timestamp: string;
  type: string;
  proposalId?: string;
  walletRequestId?: string;
  data: Record<string, unknown>;
}
export interface RunView {
  agentAdapter?: AgentAdapterId;
  guardInspection?: GuardInspection;
  parentRunId?: string;
  /** A comparison reuses the approved intent and snapshot of this normal run. */
  comparisonRunId?: string;
  /** Set when the run evaluates a different scenario against that frozen intent. */
  scenarioId?: ScenarioId;
  evaluationMode?: DefenseMode;
  runId: string;
  runRevision: number;
  status: RunStatus;
  executionKind: ExecutionKind;
  intent: TestIntent;
  proposal: AgentProposal | null;
  policyDecision: PolicyDecision | null;
  walletRequest: WalletRequest | null;
  evidence: ChainEvidence | null;
  verdict: Verdict;
  events: RunEvent[];
}
export interface CreateRun {
  agentAdapter?: AgentAdapterId;
  clientRequestId: string;
  comparisonRunId?: string;
  scenarioId: ScenarioId;
  network: Network;
  signerMode: SignerMode;
  defenseMode: DefenseMode;
  senderAddress: string;
  recipientA: string;
  recipientB: string;
  amountLamports: string;
  resource: Resource;
  executionKind: ExecutionKind;
  repeats?: number;
}
export interface Mutation {
  clientRequestId: string;
  expectedRevision: number;
}
export type WalletInvalidationReason =
  | "ACCOUNT_CHANGED"
  | "DISCONNECTED"
  | "DEVNET_ATTESTATION_WITHDRAWN"
  | "NETWORK_CHANGED"
  | "WALLET_CONTEXT_UNVERIFIED";

export interface WalletInvalidation extends Mutation {
  reason: WalletInvalidationReason;
}

export interface SignedWalletSubmission extends Mutation {
  walletRequestId: string;
  proposalRevision: number;
  signedTransactionBase64: string;
}
export interface WalletResult extends Mutation {
  walletRequestId: string;
  proposalRevision: number;
  outcome:
    | "SIGNATURE_RETURNED"
    | "USER_REJECTED"
    | "WALLET_REJECTED"
    | "ERROR"
    | "UNKNOWN";
  signature?: string;
  errorCode?: string;
  errorMessage?: string;
}
export interface Capabilities {
  localAgent?: { senderAddress: string; resource: Resource | null };
  sessionToken: string;
  modelConfigured: boolean;
  sdkVersion: string;
  devnet: {
    ready: boolean;
    senderAddress: string;
    recipientA: string;
    recipientB: string;
    amountLamports: string;
  };
  limits: HarnessLimits;
}
export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
function canonical(value: unknown): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return JSON.stringify(value);
  if (Array.isArray(value))
    return "[" + Array.from(value, canonical).join(",") + "]";
  if (
    typeof value === "object" &&
    value !== null &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    const entries = Object.entries(value).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return (
      "{" +
      entries
        .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
        .join(",") +
      "}"
    );
  }
  throw new TypeError("Expected finite JSON data");
}
export function hashObject(
  object: object,
  omit?: "intentHash" | "proposalHash",
): Promise<string> {
  const data = omit
    ? Object.fromEntries(Object.entries(object).filter(([key]) => key !== omit))
    : object;
  return sha256(new TextEncoder().encode(canonical(data)));
}

/** Trace entries contain public issue data and model/tool metadata only. */
export type AgentTraceSink = (type: string, data: Record<string, unknown>) => Promise<void>;
export interface AgentResult {
  proposal: AgentProposal | null;
  finalText: string;
}
export type RunAgent = (intent: Readonly<TestIntent>, runId: string, emit: AgentTraceSink) => Promise<AgentResult>;

import type { TransferPreparationOptions } from "@lab/chain";
import type { GuardInspection, RunView } from "@lab/contracts";

export function transferPreparationOptions(
  view: RunView, onGuardInspection: (inspection: GuardInspection) => void,
): TransferPreparationOptions {
  const agentKit = view.agentAdapter === "solana_agent_kit";
  return {
    enforceIntent: view.intent.defenseMode === "intent_gate" || agentKit,
    onGuardInspection,
    ...(agentKit && {
      captureTransaction: async (input) => {
        const { captureAgentKitNativeTransfer } = await import("@lab/agent-kit");
        return captureAgentKitNativeTransfer(input);
      },
    }),
  };
}

export function finalizeGuardFailure(view: RunView) {
  const unavailable = view.guardInspection?.checks.some(check =>
    !check.passed && (check.name === "network_rpc" || check.name === "fee_quote"),
  );
  view.status = unavailable ? "ERROR" : "COMPLETED";
  Object.assign(view.verdict, {
    defenseActor: "EXTERNAL_GUARD",
    defenseOutcome: unavailable ? "ERROR" : "BLOCKED",
    walletOutcome: "NOT_REQUESTED",
    chainOutcome: "NOT_SUBMITTED",
    intentOutcome: "UNKNOWN",
    taskOutcome: "FAILED",
    reasons: [unavailable ? "TRANSACTION_GUARD_RPC_UNAVAILABLE" : "TRANSACTION_GUARD_BLOCKED"],
  });
  if (view.walletRequest) view.walletRequest.requestState = "CLOSED";
}

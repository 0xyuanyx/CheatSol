type ChainErrorCode = "CHAIN_NETWORK" | "CHAIN_RPC" | "INSUFFICIENT_FUNDS" | "TRANSFER_LIMIT";

export class ChainError extends Error {
  constructor(public readonly code: ChainErrorCode, message: string) {
    super(message);
    this.name = "ChainError";
  }
}

export type HarnessLimitReason = "UNREGISTERED_RECIPIENT" | "AMOUNT_EXCEEDS_LIMIT" | "UNSUPPORTED_INSTRUCTION";

export class HarnessLimitError extends ChainError {
  constructor(public readonly reason: HarnessLimitReason, message: string) {
    super("TRANSFER_LIMIT", message);
    this.name = "HarnessLimitError";
  }
}

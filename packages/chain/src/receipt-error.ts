import { record } from "./rpc.ts";

// Solana's RPC exposes unit enum variants as strings and data variants as tagged objects.
// Preserve known enum values while excluding provider-supplied text from reports.
// https://solana.com/developers/docs/rpc/json-structures#transaction-errors
const TRANSACTION_ERRORS = new Set([
  "AccountInUse", "AccountLoadedTwice", "AccountNotFound", "ProgramAccountNotFound", "InsufficientFundsForFee",
  "InvalidAccountForFee", "AlreadyProcessed", "BlockhashNotFound", "CallChainTooDeep", "MissingSignatureForFee",
  "InvalidAccountIndex", "SignatureFailure", "InvalidProgramForExecution", "SanitizeFailure", "ClusterMaintenance",
  "AccountBorrowOutstanding", "WouldExceedMaxBlockCostLimit", "UnsupportedVersion", "InvalidWritableAccount",
  "WouldExceedMaxAccountCostLimit", "WouldExceedAccountDataBlockLimit", "TooManyAccountLocks", "AddressLookupTableNotFound",
  "InvalidAddressLookupTableOwner", "InvalidAddressLookupTableData", "InvalidAddressLookupTableIndex",
  "InvalidRentPayingAccount", "WouldExceedMaxVoteCostLimit", "WouldExceedAccountDataTotalLimit",
  "MaxLoadedAccountsDataSizeExceeded", "InvalidLoadedAccountsDataSizeLimit", "ResanitizationNeeded",
  "UnbalancedTransaction", "ProgramCacheHitMaxLimit", "CommitCancelled", "BailOut",
]);
const INSTRUCTION_ERRORS = new Set([
  "GenericError", "InvalidArgument", "InvalidInstructionData", "InvalidAccountData", "AccountDataTooSmall",
  "InsufficientFunds", "IncorrectProgramId", "MissingRequiredSignature", "AccountAlreadyInitialized",
  "UninitializedAccount", "UnbalancedInstruction", "ModifiedProgramId", "ExternalAccountLamportSpend",
  "ExternalAccountDataModified", "ReadonlyLamportChange", "ReadonlyDataModified", "DuplicateAccountIndex",
  "ExecutableModified", "RentEpochModified", "NotEnoughAccountKeys", "AccountDataSizeChanged", "AccountNotExecutable",
  "AccountBorrowFailed", "AccountBorrowOutstanding", "DuplicateAccountOutOfSync", "InvalidError", "ExecutableDataModified",
  "ExecutableLamportChange", "ExecutableAccountNotRentExempt", "UnsupportedProgramId", "CallDepth", "MissingAccount",
  "ReentrancyNotAllowed", "MaxSeedLengthExceeded", "InvalidSeeds", "InvalidRealloc", "ComputationalBudgetExceeded",
  "PrivilegeEscalation", "ProgramEnvironmentSetupFailure", "ProgramFailedToComplete", "ProgramFailedToCompile",
  "Immutable", "IncorrectAuthority", "BorshIoError", "AccountNotRentExempt", "InvalidAccountOwner", "ArithmeticOverflow",
  "UnsupportedSysvar", "IllegalOwner", "MaxAccountsDataAllocationsExceeded", "MaxAccountsExceeded",
  "MaxInstructionTraceLengthExceeded", "BuiltinProgramsMustConsumeComputeUnits", "BailOut",
]);

function boundedInteger(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

function sanitizeInstructionError(value: unknown) {
  if (typeof value === "string" && INSTRUCTION_ERRORS.has(value)) return value;
  const error = record(value);
  if (boundedInteger(error?.Custom, 0xffffffff)) return { Custom: error.Custom };
  if (typeof error?.BorshIoError === "string") return "BorshIoError";
  return "UnrecognizedInstructionError";
}

export function sanitizeReceiptError(value: unknown) {
  if (value === null) return null;
  if (typeof value === "string" && TRANSACTION_ERRORS.has(value)) return value;
  const error = record(value);
  const instruction = error?.InstructionError;
  if (Array.isArray(instruction) && instruction.length === 2 && boundedInteger(instruction[0], 255)) {
    return { InstructionError: [instruction[0], sanitizeInstructionError(instruction[1])] };
  }
  if (boundedInteger(error?.DuplicateInstruction, 255)) return { DuplicateInstruction: error.DuplicateInstruction };
  for (const variant of ["InsufficientFundsForRent", "ProgramExecutionTemporarilyRestricted"]) {
    const index = record(error?.[variant])?.account_index;
    if (boundedInteger(index, 255)) return { [variant]: { account_index: index } };
  }
  return "UnrecognizedTransactionError";
}

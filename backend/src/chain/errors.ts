import type { FailedTransactionMetadata } from "litesvm";
import * as multisig from "@sqds/multisig";

export interface TxError {
  /** Stable machine-readable code, e.g. "InvalidDestination", "AccountNotInitialized". */
  code: string;
  /** Numeric program error code when the failure came from a program. */
  number: number | null;
  message: string;
}

/** Anchor framework errors that Squads surfaces (not in the Squads IDL). */
const ANCHOR_ERRORS: Record<number, string> = {
  2006: "ConstraintSeeds",
  3007: "AccountOwnedByWrongProgram",
  3012: "AccountNotInitialized",
};

const ANCHOR_LOG = /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*?)\.?$/;
const CUSTOM_HEX = /custom program error: 0x([0-9a-f]+)/i;

export function decodeTxError(res: FailedTransactionMetadata, logs: string[]): TxError {
  for (const line of logs) {
    const m = ANCHOR_LOG.exec(line);
    if (m) return { code: m[1], number: Number(m[2]), message: m[3] };
  }
  for (const line of logs) {
    const m = CUSTOM_HEX.exec(line);
    if (m) {
      const n = parseInt(m[1], 16);
      const known = multisig.generated.errorFromCode(n);
      if (known) return { code: known.name, number: n, message: known.message };
      if (ANCHOR_ERRORS[n]) return { code: ANCHOR_ERRORS[n], number: n, message: ANCHOR_ERRORS[n] };
      return { code: "ProgramError", number: n, message: line };
    }
  }
  return { code: "TransactionError", number: null, message: res.toString() };
}

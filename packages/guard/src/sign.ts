import { Connection } from "@solana/web3.js";
import { inspectTransfer, type TransferInspectionInput } from "./index.ts";
import type { GuardInspection } from "@lab/contracts";

export { inspectTransfer };
export type { TransferInspectionInput, GuardInspection };

export class TransferGuardError extends Error {
  constructor(readonly inspection: GuardInspection) {
    super(inspection.checks.filter(check => !check.passed)
      .map(check => check.name === "instructions" ? `${check.name}: ${check.detail}` : check.name).join(", "));
    this.name = "TransferGuardError";
  }
}

export type GuardedTransferInput = Pick<TransferInspectionInput,
  "network" | "rpcEndpoint" | "connection" | "expectedGenesisHash" | "limits" | "serializedTransactionBase64"> & {
  approved: { sender: string; recipient: string; amountLamports: string };
};

export async function guardedSignTransfer(input: GuardedTransferInput, signOnly: (unsigned: string) => Promise<string>) {
  // Snapshot application-owned approval before either the RPC or wallet yields.
  const { sender, recipient, amountLamports } = input.approved;
  const policy: TransferInspectionInput = {
    network: input.network, rpcEndpoint: input.rpcEndpoint, connection: input.connection ?? new Connection(input.rpcEndpoint, {
      commitment: "confirmed", disableRetryOnRateLimit: true,
      fetch: (url, options) => fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(10_000) }),
    }),
    expectedGenesisHash: input.expectedGenesisHash, limits: { ...input.limits },
    serializedTransactionBase64: input.serializedTransactionBase64,
    expectedSigner: sender, expectedRecipient: recipient, expectedAmountLamports: amountLamports,
    authorizedIntent: { recipientAddress: recipient, amountLamports },
  };
  const before = await inspectTransfer(policy);
  if (before.effect !== "ALLOW" || !before.messageDigest) throw new TransferGuardError(before);
  const signedTransactionBase64 = await signOnly(policy.serializedTransactionBase64);
  const after = await inspectTransfer({ ...policy, serializedTransactionBase64: signedTransactionBase64,
    expectedMessageDigest: before.messageDigest, signatureState: "signed" });
  if (after.effect !== "ALLOW") throw new TransferGuardError(after);
  return { signedTransactionBase64, before, after };
}

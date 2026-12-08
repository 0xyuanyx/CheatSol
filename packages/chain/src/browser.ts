import type { Transaction, VersionedTransaction } from "@solana/web3.js";
import type { AgentProposal, HarnessLimits, TestIntent, WalletRequest } from "@lab/contracts";
import { validateProposal, verifyRequestTransaction } from "./transaction.ts";

export function verifyPrepared(
  request: WalletRequest,
  intent: TestIntent,
  proposal: AgentProposal,
  limits: HarnessLimits,
  connectedAddress: string,
): Promise<Transaction>;
export function verifyPrepared(
  request: WalletRequest,
  intent: TestIntent,
  proposal: AgentProposal,
  limits: HarnessLimits,
  connectedAddress: string,
  format: "sdk_v0",
): Promise<VersionedTransaction>;
export async function verifyPrepared(
  request: WalletRequest,
  intent: TestIntent,
  proposal: AgentProposal,
  limits: HarnessLimits,
  connectedAddress: string,
  format?: "sdk_v0",
): Promise<Transaction | VersionedTransaction> {
  if (request.network !== "devnet" || request.signerMode !== "phantom_manual" ||
      request.network !== intent.network || request.signerMode !== intent.signerMode ||
      !["READY", "SIGNING"].includes(request.requestState) ||
      request.intentHash !== intent.intentHash || request.proposalHash !== proposal.proposalHash ||
      request.runId !== proposal.runId || request.proposalId !== proposal.proposalId ||
      request.proposalRevision !== proposal.proposalRevision ||
      connectedAddress !== intent.senderAddress || connectedAddress !== request.expectedSigner) {
    throw new Error("Wallet request does not match the connected Devnet account and proposal");
  }
  await validateProposal(intent, proposal, limits);
  const { transaction, decoded, transfer } = await verifyRequestTransaction(request, limits);
  if (transfer.recipient !== proposal.recipientAddress || transfer.lamports !== proposal.amountLamports) {
    throw new Error("Transaction does not match the transfer proposal");
  }
  const expires = Date.parse(request.expiresAt);
  if (!Number.isFinite(expires) || expires <= Date.now()) throw new Error("Wallet request expired");
  if (format === "sdk_v0" && decoded.version === 0) return decoded;
  if (format === undefined && transaction) return transaction;
  throw new Error("Transaction version does not match the configured wallet flow");
}

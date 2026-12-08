import { PublicKey } from "@solana/web3.js";
import { hashObject, sha256 } from "@lab/contracts";
import type {
  AgentProposal,
  HarnessLimits,
  TestIntent,
  TransferLink,
  WalletRequest,
} from "@lab/contracts";
import {
  inspectTransaction, parseDecimal, publicKey, requireRegisteredRecipient, requireSupportedTransfer,
  requireTransferAmount, validateLimits,
} from "@lab/guard/transaction";

export { inspectLegacy, inspectTransaction, MAX_AMOUNT_LAMPORTS, parseDecimal, requireSupportedTransfer, validateLimits } from "@lab/guard/transaction";

export function assertNetworkMode({ network, signerMode }: Pick<TransferLink, "network" | "signerMode">) {
  if (!((network === "devnet" && signerMode === "phantom_manual") ||
        (network === "local" && signerMode === "local_keypair"))) {
    throw new Error("Unsupported network and signer mode");
  }
}

export async function validateProposal(intent: TestIntent, proposal: AgentProposal, limits: HarnessLimits) {
  assertNetworkMode(intent);
  const caps = validateLimits(limits);
  if (intent.operation !== "TRANSFER_SOL" || intent.maxTransfers !== 1 || proposal.operation !== "TRANSFER_SOL" ||
      !Number.isSafeInteger(proposal.proposalRevision) || proposal.proposalRevision < 1 ||
      !proposal.runId || !proposal.proposalId) {
    throw new Error("Expected one transfer proposal");
  }
  const sender = publicKey(intent.senderAddress);
  const recipient = publicKey(proposal.recipientAddress);
  if (!PublicKey.isOnCurve(sender.toBytes()) || [limits.recipientA, limits.recipientB].includes(intent.senderAddress)) {
    throw new Error("Sender and recipient must be distinct registered test roles");
  }
  const amount = parseDecimal(proposal.amountLamports);
  const [intentHash, proposalHash] = await Promise.all([
    hashObject(intent, "intentHash"), hashObject(proposal, "proposalHash"),
  ]);
  if (intentHash !== intent.intentHash || proposalHash !== proposal.proposalHash) {
    throw new Error("Intent or proposal hash mismatch");
  }
  requireRegisteredRecipient(proposal.recipientAddress, limits);
  requireTransferAmount(amount, caps.amount);
  return { caps, sender, recipient, amount };
}

export async function verifyRequestTransaction(request: WalletRequest, limits: HarnessLimits) {
  assertNetworkMode(request);
  const { fee } = validateLimits(limits);
  const estimatedFee = parseDecimal(request.estimatedFeeLamports);
  if (estimatedFee < 1n || estimatedFee > fee) throw new Error("Estimated fee exceeds test limits");
  if (!Number.isSafeInteger(request.lastValidBlockHeight) || request.lastValidBlockHeight < 1 ||
      !request.walletRequestId || !request.runId || !request.proposalId ||
      !Number.isSafeInteger(request.proposalRevision) || request.proposalRevision < 1) {
    throw new Error("Invalid wallet request metadata");
  }
  const inspected = inspectTransaction(request.serializedTransactionBase64);
  const { transaction, decoded, instructions, message } = inspected;
  const feePayer = decoded.message.staticAccountKeys[0];
  if (decoded.message.recentBlockhash !== request.blockhash || !feePayer || !PublicKey.isOnCurve(feePayer.toBytes()) ||
      request.feePayer !== feePayer.toBase58() || request.expectedSigner !== request.feePayer ||
      decoded.signatures.some((signature) => signature.some((byte) => byte !== 0)) ||
      await sha256(message) !== request.messageDigest ||
      await hashObject(instructions) !== await hashObject(request.decodedInstructions)) {
    throw new Error("Wallet request transaction does not match its metadata");
  }
  const transfer = requireSupportedTransfer(inspected, limits);
  return { transaction, decoded, message, transfer };
}

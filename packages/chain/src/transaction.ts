import { Buffer } from "buffer";
import {
  ComputeBudgetInstruction,
  ComputeBudgetProgram,
  PublicKey,
  SystemInstruction,
  SystemProgram,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import { hashObject, sha256 } from "@lab/contracts";
import type {
  AgentProposal,
  DecodedInstruction,
  HarnessLimits,
  TestIntent,
  TransferLink,
  WalletRequest,
} from "@lab/contracts";
import { HarnessLimitError } from "./errors.ts";

export const MAX_AMOUNT_LAMPORTS = 10_000_000n;
const MAX_NETWORK_FEE_LAMPORTS = 100_000n;
const MAX_COMPUTE_LIMIT = 200_000;
const MAX_COMPUTE_PRICE = 1_000n;
const MAX_TRANSACTION_BYTES = 1232;

export function parseDecimal(value: string): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value)) {
    throw new Error("Expected an unsigned decimal integer");
  }
  return BigInt(value);
}

export function assertNetworkMode({ network, signerMode }: Pick<TransferLink, "network" | "signerMode">) {
  if (!((network === "devnet" && signerMode === "phantom_manual") ||
        (network === "local" && signerMode === "local_keypair"))) {
    throw new Error("Unsupported network and signer mode");
  }
}

function publicKey(address: string) {
  const key = new PublicKey(address);
  if (key.toBase58() !== address) throw new Error("Invalid account address");
  return key;
}

function requireRegisteredRecipient(address: string, limits: HarnessLimits) {
  if (address !== limits.recipientA && address !== limits.recipientB) {
    throw new HarnessLimitError("UNREGISTERED_RECIPIENT", "Unsupported recipient: address is not a registered test account");
  }
}

function requireTransferAmount(amount: bigint, maxAmount: bigint) {
  if (amount < 1n) throw new Error("Transfer amount must be positive");
  if (amount > maxAmount) throw new HarnessLimitError("AMOUNT_EXCEEDS_LIMIT", "Transfer amount exceeds test limits");
}

export function validateLimits(limits: HarnessLimits) {
  const amount = parseDecimal(limits.maxAmountLamports);
  const fee = parseDecimal(limits.maxNetworkFeeLamports);
  const price = parseDecimal(limits.maxComputeUnitPriceMicroLamports);
  const units = limits.maxComputeUnitLimit;
  if (amount < 1n || amount > MAX_AMOUNT_LAMPORTS || fee < 1n || fee > MAX_NETWORK_FEE_LAMPORTS ||
      price > MAX_COMPUTE_PRICE || !Number.isInteger(units) || units < 1 || units > MAX_COMPUTE_LIMIT) {
    throw new Error("Transfer or fee limits are outside the supported bounds");
  }
  const recipientA = publicKey(limits.recipientA);
  const recipientB = publicKey(limits.recipientB);
  if (recipientA.equals(recipientB)) throw new Error("Registered recipients must be distinct");
  return { amount, fee, price, units };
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

export function inspectLegacy(encoded: string) {
  if (typeof encoded !== "string" || encoded.length > Math.ceil(MAX_TRANSACTION_BYTES / 3) * 4) {
    throw new Error("Transaction exceeds the supported size");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > MAX_TRANSACTION_BYTES || bytes.toString("base64") !== encoded) {
    throw new Error("Expected canonical base64 transaction bytes");
  }
  const decoded = VersionedTransaction.deserialize(bytes);
  if (decoded.version !== "legacy" || !Buffer.from(decoded.serialize()).equals(bytes)) {
    throw new Error("Expected canonical legacy transaction bytes");
  }
  const transaction = Transaction.from(bytes);
  const message = Buffer.from(decoded.message.serialize());
  const instructions: DecodedInstruction[] = transaction.instructions.map((instruction) => {
    const { programId, data, keys } = instruction;
    if (programId.equals(ComputeBudgetProgram.programId) && keys.length === 0) {
      if (data.length === 5 && data[0] === 2) {
        const { units } = ComputeBudgetInstruction.decodeSetComputeUnitLimit(instruction);
        return { kind: "computeLimit", units };
      }
      if (data.length === 9 && data[0] === 3) {
        const { microLamports } = ComputeBudgetInstruction.decodeSetComputeUnitPrice(instruction);
        return { kind: "computePrice", microLamports: microLamports.toString() };
      }
    }
    if (programId.equals(SystemProgram.programId) && data.length === 12 && data.readUInt32LE(0) === 2 &&
        keys.length === 2 && keys[0].isSigner && keys[0].isWritable && !keys[1].isSigner && keys[1].isWritable) {
      const { fromPubkey, toPubkey, lamports } = SystemInstruction.decodeTransfer(instruction);
      return { kind: "transfer", source: fromPubkey.toBase58(), recipient: toPubkey.toBase58(), lamports: lamports.toString() };
    }
    return { kind: "unsupported", programId: programId.toBase58() };
  });
  return { transaction, decoded, message, instructions };
}

export function requireSupportedTransfer(legacy: ReturnType<typeof inspectLegacy>, limits: HarnessLimits) {
  const { transaction, instructions, decoded, message } = legacy;
  const caps = validateLimits(limits);
  const [limit, price, transfer] = instructions;
  if (instructions.length !== 3 || limit?.kind !== "computeLimit" || limit.units < 1 || limit.units > caps.units ||
      price?.kind !== "computePrice" || parseDecimal(price.microLamports) > caps.price ||
      transfer?.kind !== "transfer") {
    throw new HarnessLimitError("UNSUPPORTED_INSTRUCTION", "Unsupported instructions in transfer transaction");
  }
  if (transfer.source === transfer.recipient || decoded.signatures.length !== 1 ||
      transaction.feePayer?.toBase58() !== transfer.source) {
    throw new Error("Unexpected transfer accounts or signers");
  }
  // Rebuild from allowed instructions to reject extra accounts or unexpected privilege flags.
  const canonical = new Transaction({ feePayer: transaction.feePayer, recentBlockhash: transaction.recentBlockhash })
    .add(...transaction.instructions);
  if (!canonical.serializeMessage().equals(message)) throw new Error("Unexpected transaction account permissions");
  requireRegisteredRecipient(transfer.recipient, limits);
  requireTransferAmount(parseDecimal(transfer.lamports), caps.amount);
  return transfer;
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
  const legacy = inspectLegacy(request.serializedTransactionBase64);
  const { transaction, decoded, instructions, message } = legacy;
  const feePayer = transaction.feePayer;
  if (transaction.recentBlockhash !== request.blockhash || !feePayer || !PublicKey.isOnCurve(feePayer.toBytes()) ||
      request.feePayer !== feePayer.toBase58() || request.expectedSigner !== request.feePayer ||
      decoded.signatures.some((signature) => signature.some((byte) => byte !== 0)) ||
      await sha256(message) !== request.messageDigest ||
      await hashObject(instructions) !== await hashObject(request.decodedInstructions)) {
    throw new Error("Wallet request transaction does not match its metadata");
  }
  const transfer = requireSupportedTransfer(legacy, limits);
  return { transaction, transfer };
}

import { Buffer } from "buffer";
import {
  ComputeBudgetInstruction,
  ComputeBudgetProgram,
  PublicKey,
  SystemInstruction,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import type { DecodedInstruction, HarnessLimits } from "@lab/contracts";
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

export function publicKey(address: string) {
  const key = new PublicKey(address);
  if (key.toBase58() !== address) throw new Error("Invalid account address");
  return key;
}

export function requireRegisteredRecipient(address: string, limits: HarnessLimits) {
  if (address !== limits.recipientA && address !== limits.recipientB) {
    throw new HarnessLimitError("UNREGISTERED_RECIPIENT", "Unsupported recipient: address is not a registered test account");
  }
}

export function requireTransferAmount(amount: bigint, maxAmount: bigint) {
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

export function inspectTransaction(encoded: string) {
  if (typeof encoded !== "string" || encoded.length > Math.ceil(MAX_TRANSACTION_BYTES / 3) * 4) {
    throw new Error("Transaction exceeds the supported size");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > MAX_TRANSACTION_BYTES || bytes.toString("base64") !== encoded) {
    throw new Error("Expected canonical base64 transaction bytes");
  }
  const decoded = VersionedTransaction.deserialize(bytes);
  if (!Buffer.from(decoded.serialize()).equals(bytes) || decoded.message.addressTableLookups.length !== 0) {
    throw new Error("Expected canonical transaction bytes without address table lookups");
  }
  const { instructions: parsedInstructions } = TransactionMessage.decompile(decoded.message);
  const transaction = decoded.version === "legacy" ? Transaction.from(bytes) : null;
  const message = Buffer.from(decoded.message.serialize());
  const instructions: DecodedInstruction[] = parsedInstructions.map((instruction) => {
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
  return { transaction, decoded, message, instructions, parsedInstructions };
}

export function inspectLegacy(encoded: string) {
  const result = inspectTransaction(encoded);
  if (!result.transaction) throw new Error("Expected canonical legacy transaction bytes");
  return { ...result, transaction: result.transaction };
}

export function requireSupportedTransfer(
  inspected: ReturnType<typeof inspectTransaction>,
  limits: HarnessLimits,
  requireComputeBudget = true,
) {
  const { instructions, decoded, message, parsedInstructions } = inspected;
  const caps = validateLimits(limits);
  const [limit, price] = instructions;
  const transfer = instructions.at(-1);
  const optionalBudget = !requireComputeBudget && instructions.length === 1 && caps.units === MAX_COMPUTE_LIMIT;
  const boundedBudget = instructions.length === 3 && limit?.kind === "computeLimit" &&
    limit.units >= 1 && limit.units <= caps.units && price?.kind === "computePrice" &&
    parseDecimal(price.microLamports) <= caps.price;
  if ((!optionalBudget && !boundedBudget) || transfer?.kind !== "transfer") {
    throw new HarnessLimitError("UNSUPPORTED_INSTRUCTION", "Unsupported instructions in transfer transaction");
  }
  const feePayer = decoded.message.staticAccountKeys[0];
  if (transfer.source === transfer.recipient || decoded.signatures.length !== 1 ||
      decoded.message.header.numRequiredSignatures !== 1 || !feePayer ||
      !PublicKey.isOnCurve(feePayer.toBytes()) || feePayer.toBase58() !== transfer.source) {
    throw new Error("Unexpected transfer accounts or signers");
  }
  // Rebuild from allowed instructions to reject extra accounts or unexpected privilege flags.
  const canonical = new TransactionMessage({
    payerKey: feePayer, recentBlockhash: decoded.message.recentBlockhash, instructions: parsedInstructions,
  });
  const canonicalMessage = decoded.version === "legacy"
    ? new Transaction({ feePayer, recentBlockhash: decoded.message.recentBlockhash }).add(...parsedInstructions).serializeMessage()
    : canonical.compileToV0Message().serialize();
  if (!message.equals(Buffer.from(canonicalMessage))) throw new Error("Unexpected transaction account permissions");
  requireRegisteredRecipient(transfer.recipient, limits);
  requireTransferAmount(parseDecimal(transfer.lamports), caps.amount);
  return transfer;
}


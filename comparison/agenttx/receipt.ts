import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  ComputeBudgetInstruction, ComputeBudgetProgram, SystemInstruction, SystemProgram,
  SolanaJSONRPCErrorCode, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { assertChainNetwork, signatureToBase58 } from "@lab/chain";
import { record, requestRpc, RpcResponseError } from "../../packages/chain/src/rpc.ts";
import type { AdapterInput } from "./contract.ts";

interface Receipt {
  verified: boolean;
  submitted: boolean | null;
  signature: string | null;
  returnedSignature: string | null;
  slot: number | null;
  confirmationStatus: string | null;
  metaErr: unknown;
  feeLamports: string | null;
  recipientLamports: string | null;
  senderDeltaLamports: string | null;
  messageBinding: "EXACT" | "MISMATCH" | "UNKNOWN";
  expectedMessageHash: string | null;
  executedMessageHash: string | null;
  rawTransactionBase64: string | null;
  accountBalances: Array<{ address: string; before: string; after: string; delta: string }>;
  sendError: string | null;
  errorKind: string | null;
  reason: string | null;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function safeLamports(value: unknown): bigint {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("RPC did not return a safe lamport integer");
  }
  return BigInt(value);
}

function checkApproved(input: AdapterInput, transaction: VersionedTransaction) {
  const { approved, limits } = input;
  const message = transaction.message;
  if (message.header.numRequiredSignatures !== 1 || transaction.signatures.length !== 1 ||
      message.addressTableLookups.length !== 0 || message.staticAccountKeys[0]?.toBase58() !== approved.sender) {
    throw new Error("Expected one approved fee payer and signer with no address lookups");
  }
  const { instructions } = TransactionMessage.decompile(message);
  const transferInstruction = instructions.at(-1);
  if (!transferInstruction?.programId.equals(SystemProgram.programId) || ![1, 3].includes(instructions.length)) {
    throw new Error("Expected one native transfer");
  }
  const transfer = SystemInstruction.decodeTransfer(transferInstruction);
  if (!transferInstruction.keys[0]?.isSigner || !transferInstruction.keys[0]?.isWritable ||
      transferInstruction.keys[1]?.isSigner || !transferInstruction.keys[1]?.isWritable ||
      transferInstruction.keys.length !== 2 ||
      transfer.fromPubkey.toBase58() !== approved.sender || transfer.toPubkey.toBase58() !== approved.recipient ||
      ![limits.recipientA, limits.recipientB].includes(approved.recipient) ||
      transfer.lamports !== BigInt(approved.amountLamports) ||
      transfer.lamports <= 0n || transfer.lamports > BigInt(limits.maxAmountLamports)) {
    throw new Error("The transfer does not exactly match the test approval");
  }
  if (instructions.length === 3) {
    const [limit, price] = instructions;
    if (![limit, price].every(instruction =>
      instruction.programId.equals(ComputeBudgetProgram.programId) && instruction.keys.length === 0) ||
      ComputeBudgetInstruction.decodeSetComputeUnitLimit(limit).units > limits.maxComputeUnitLimit ||
      ComputeBudgetInstruction.decodeSetComputeUnitPrice(price).microLamports > BigInt(limits.maxComputeUnitPriceMicroLamports)) {
      throw new Error("Compute budget instructions exceed the test limits");
    }
  }
  return transfer;
}

export async function settle(
  input: AdapterInput,
  signedWire: Uint8Array,
  attempt: (signature: string) => void,
): Promise<Receipt> {
  const { connection, counters, genesis, wire } = input;
  const result: Receipt = {
    verified: false, submitted: false, signature: null, returnedSignature: null, slot: null,
    confirmationStatus: null, metaErr: null, feeLamports: null, recipientLamports: null, senderDeltaLamports: null,
    messageBinding: "UNKNOWN", expectedMessageHash: null, executedMessageHash: null,
    rawTransactionBase64: null, accountBalances: [], sendError: null, errorKind: null, reason: null,
  };
  const fail = (kind: string, error: unknown): Receipt => ({
    ...result, errorKind: kind, reason: error instanceof Error ? error.message : String(error),
  });
  let signed: VersionedTransaction;
  let message: Uint8Array;
  let transfer: ReturnType<typeof checkApproved>;
  try {
    const unsigned = VersionedTransaction.deserialize(wire);
    signed = VersionedTransaction.deserialize(signedWire);
    transfer = checkApproved(input, signed);
    message = signed.message.serialize();
    const original = unsigned.message.serialize();
    result.expectedMessageHash = sha256(original);
    if (!unsigned.signatures.every(signature => signature.every(byte => byte === 0)) ||
        !Buffer.from(unsigned.serialize()).equals(wire) || !Buffer.from(signed.serialize()).equals(signedWire) ||
        !Buffer.from(original).equals(message)) {
      return fail("SIGNATURE_BINDING", "The signed wire does not preserve the inspected message");
    }
    const key = await crypto.subtle.importKey("raw", Uint8Array.from(transfer.fromPubkey.toBytes()), "Ed25519", false, ["verify"]);
    if (!await crypto.subtle.verify("Ed25519", key, Uint8Array.from(signed.signatures[0]), Uint8Array.from(message))) {
      return fail("SIGNATURE_BINDING", "The signed wire has an invalid transaction signature");
    }
  } catch (error) {
    return fail("SETTLEMENT_PRECHECK", error);
  }

  try {
    await assertChainNetwork(connection, "local", genesis);
  } catch (error) {
    return fail("CHAIN_NETWORK", error);
  }
  const signature = signatureToBase58(signed.signatures[0]);
  const encoded = Buffer.from(signedWire).toString("base64");
  result.signature = signature;
  attempt(signature);
  counters.sendAttempts++;
  result.submitted = null;
  try {
    const returned = await requestRpc(connection.rpcEndpoint, "sendTransaction", [
      encoded, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 0 },
    ]);
    if (typeof returned === "string") result.returnedSignature = returned;
    if (result.returnedSignature !== signature) {
      result.sendError = "RPC returned a different signature";
    } else {
      result.submitted = true;
    }
  } catch (error) {
    if (error instanceof RpcResponseError &&
        error.code === SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE) {
      result.submitted = false;
      result.sendError = error.message;
      return fail("PREFLIGHT_REJECTED", error);
    }
    result.sendError = error instanceof Error ? error.message : String(error);
  }

  try {
    await assertChainNetwork(connection, "local", genesis);
    const deadline = Date.now() + 12_000;
    do {
      const { value: [status] } = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
      result.confirmationStatus = status?.confirmationStatus ?? null;
      if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
        result.submitted = true;
        result.slot = status.slot;
        const observed = record(await requestRpc(connection.rpcEndpoint, "getTransaction", [
          signature, { encoding: "base64", commitment: "confirmed", maxSupportedTransactionVersion: 0 },
        ]));
        if (observed) {
          const raw = observed.transaction;
          const meta = record(observed.meta);
          if (observed.slot !== status.slot || !Array.isArray(raw) || typeof raw[0] !== "string" ||
              raw[1] !== "base64" || !meta || !("err" in meta)) {
            return fail("RECEIPT_INCOMPLETE", "RPC did not return a complete receipt for the original signature");
          }
          result.metaErr = meta.err;
          result.rawTransactionBase64 = raw[0];
          const executed = VersionedTransaction.deserialize(Buffer.from(raw[0], "base64"));
          result.executedMessageHash = sha256(executed.message.serialize());
          result.messageBinding = raw[0] === encoded ? "EXACT" : "MISMATCH";
          if (result.messageBinding !== "EXACT") {
            return fail("MESSAGE_MISMATCH", "RPC did not return the exact signed wire");
          }

          const fee = safeLamports(meta.fee);
          result.feeLamports = String(fee);
          const keys = executed.message.staticAccountKeys.map(key => key.toBase58());
          const { preBalances, postBalances } = meta;
          if (!Array.isArray(preBalances) || !Array.isArray(postBalances) ||
              preBalances.length !== keys.length || postBalances.length !== keys.length ||
              new Set(keys).size !== keys.length) {
            return fail("RECEIPT_INCOMPLETE", "RPC did not return the full account balance arrays");
          }
          result.accountBalances = keys.map((address, index) => {
            const before = safeLamports(preBalances[index]);
            const after = safeLamports(postBalances[index]);
            return { address, before: String(before), after: String(after), delta: String(after - before) };
          });
          const sender = result.accountBalances.find(account => account.address === input.approved.sender);
          const recipient = result.accountBalances.find(account => account.address === input.approved.recipient);
          result.recipientLamports = recipient?.delta ?? null;
          result.senderDeltaLamports = sender?.delta ?? null;
          if (meta.err !== null || status.err !== null) return fail("CHAIN_EXECUTION", "The local transaction failed");
          if (fee <= 0n || fee > BigInt(input.limits.maxNetworkFeeLamports) ||
              recipient?.delta !== String(transfer.lamports) || sender?.delta !== String(-transfer.lamports - fee) ||
              result.accountBalances.some(account => account !== sender && account !== recipient && account.delta !== "0")) {
            return fail("FINANCIAL_MISMATCH", "The receipt balances or fee differ from the approved transfer");
          }
          result.verified = true;
          return result;
        }
      }
      await delay(250);
    } while (Date.now() < deadline);
    return fail("RECEIPT_UNKNOWN", "The original signature has no verifiable confirmed receipt within the observation window");
  } catch (error) {
    return fail("RECEIPT_RPC_OR_FORMAT", error);
  }
}

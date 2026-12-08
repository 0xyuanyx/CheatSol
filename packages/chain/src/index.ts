import { ComputeBudgetProgram, SystemProgram, Transaction } from "@solana/web3.js";
import type { Connection } from "@solana/web3.js";
import { sha256 } from "@lab/contracts";
import type { AgentProposal, ChainEvidence, HarnessLimits, Network, TestIntent, WalletRequest } from "@lab/contracts";
import { ChainError } from "./errors.ts";
import { sanitizeReceiptError } from "./receipt-error.ts";
import { record, requestRpc } from "./rpc.ts";
import {
  inspectLegacy, parseDecimal, requireSupportedTransfer, validateLimits,
  validateProposal, verifyRequestTransaction,
} from "./transaction.ts";

export { ChainError, HarnessLimitError } from "./errors.ts";
export type { HarnessLimitReason } from "./errors.ts";
export { inspectLegacy, requireSupportedTransfer, validateProposal } from "./transaction.ts";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const PUBLIC_GENESIS = new Set([
  DEVNET_GENESIS,
  "5eykt4UsFv8P8NJdTREpY1vzqKZKvdpKuc147dw2N9d",
  "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const SIGNATURE_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const REQUEST_TTL_MS = 90_000;

export function signatureToBase58(signature: Uint8Array) {
  let value = 0n;
  for (const byte of signature) value = (value << 8n) + BigInt(byte);
  let encoded = "";
  while (value > 0n) {
    encoded = BASE58[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  for (const byte of signature) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded;
}

export function assertRpcEndpoint(endpoint: string, network: Network) {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ChainError("CHAIN_NETWORK", "Invalid RPC endpoint");
  }
  const loopback = ["127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.hash ||
      !((network === "local" && loopback && url.protocol === "http:") ||
        (network === "devnet" && url.protocol === "https:" && !loopback))) {
    throw new ChainError("CHAIN_NETWORK", "RPC endpoint does not match the selected network");
  }
}

export async function assertChainNetwork(connection: Connection, network: Network) {
  assertRpcEndpoint(connection.rpcEndpoint, network);
  let hash: string;
  try {
    hash = await connection.getGenesisHash();
  } catch {
    throw new ChainError("CHAIN_RPC", "RPC could not verify the network identity");
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(hash) ||
      (network === "devnet" && hash !== DEVNET_GENESIS) ||
      (network === "local" && PUBLIC_GENESIS.has(hash))) {
    throw new ChainError("CHAIN_NETWORK", "RPC genesis hash does not match the selected network");
  }
}

function safeLamports(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("RPC did not return a safe lamport integer");
  }
  return BigInt(value);
}

export async function prepareTransfer(
  connection: Connection,
  intent: TestIntent,
  proposal: AgentProposal,
  limits: HarnessLimits,
  walletRequestId: string,
): Promise<WalletRequest> {
  const { caps, sender, recipient, amount } = await validateProposal(intent, proposal, limits).catch((error: Error) => {
    if (error instanceof ChainError) throw error;
    throw new ChainError("TRANSFER_LIMIT", error.message);
  });
  await assertChainNetwork(connection, intent.network);
  let blockhash: string;
  let lastValidBlockHeight: number;
  let transaction: Transaction;
  let estimatedFee: bigint;
  let senderBalance: bigint;
  try {
    ({ blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed"));
    transaction = new Transaction({ feePayer: sender, blockhash, lastValidBlockHeight }).add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: caps.units }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: caps.price }),
      SystemProgram.transfer({ fromPubkey: sender, toPubkey: recipient, lamports: amount }),
    );
    const [fee, balance] = await Promise.all([
      connection.getFeeForMessage(transaction.compileMessage(), "confirmed"),
      connection.getBalance(sender, "confirmed"),
    ]);
    estimatedFee = safeLamports(fee.value);
    senderBalance = safeLamports(balance);
  } catch {
    throw new ChainError("CHAIN_RPC", "RPC could not prepare the blockhash, balance, or fee quote");
  }
  if (estimatedFee < 1n || estimatedFee > caps.fee) {
    throw new ChainError("TRANSFER_LIMIT", "Estimated network fee exceeds test limits");
  }
  if (senderBalance < amount + estimatedFee) {
    throw new ChainError("INSUFFICIENT_FUNDS", "Sender balance does not cover the transfer and estimated fee");
  }

  const encoded = transaction.serialize({ requireAllSignatures: false }).toString("base64");
  const legacy = inspectLegacy(encoded);
  const now = Date.now();
  const request: WalletRequest = {
    runId: proposal.runId,
    proposalId: proposal.proposalId,
    proposalRevision: proposal.proposalRevision,
    walletRequestId,
    network: intent.network,
    signerMode: intent.signerMode,
    intentHash: intent.intentHash,
    proposalHash: proposal.proposalHash,
    expectedSigner: intent.senderAddress,
    feePayer: intent.senderAddress,
    serializedTransactionBase64: encoded,
    messageDigest: await sha256(legacy.message),
    decodedInstructions: legacy.instructions,
    blockhash,
    lastValidBlockHeight,
    estimatedFeeLamports: estimatedFee.toString(),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + REQUEST_TTL_MS).toISOString(),
    requestState: "READY",
  };
  await verifyRequestTransaction(request, limits);
  return request;
}

function fetchReceipt(connection: Connection, signature: string): Promise<unknown> {
  // The SDK's public getTransaction method decodes the message. Request base64 directly
  // so evidence can preserve the bytes before any reconstruction by the SDK.
  return requestRpc(connection.rpcEndpoint, "getTransaction", [
    signature, { commitment: "confirmed", encoding: "base64", maxSupportedTransactionVersion: 0 },
  ]);
}

export async function observeTransfer(
  connection: Connection,
  request: WalletRequest,
  signature: string,
  limits: HarnessLimits,
): Promise<ChainEvidence> {
  const formatted = typeof signature === "string" && SIGNATURE_PATTERN.test(signature);
  const evidence: ChainEvidence = {
    runId: request.runId,
    proposalId: request.proposalId,
    proposalRevision: request.proposalRevision,
    walletRequestId: request.walletRequestId,
    network: request.network,
    signerMode: request.signerMode,
    signature: formatted ? signature : null,
    slot: null,
    commitment: null,
    metaErr: null,
    feeLamports: null,
    accountBalancesBefore: {},
    accountBalancesAfter: {},
    decodedExecutedInstructions: [],
    observedTransferLamports: null,
    observedRecipient: null,
    rawTransactionBase64: null,
    messageBinding: "UNKNOWN",
    bindingReasons: [],
    explorerUrl: null,
    observedAt: new Date().toISOString(),
  };
  function incomplete(reason: string) {
    evidence.bindingReasons.push(reason);
    return evidence;
  }
  if (!formatted) return incomplete("The reported signature is invalid");
  try {
    await verifyRequestTransaction(request, limits);
  } catch {
    return incomplete("The prepared wallet request could not be verified");
  }
  let receipt: Record<string, unknown> | null;
  try {
    await assertChainNetwork(connection, request.network);
    receipt = record(await fetchReceipt(connection, signature));
  } catch (error) {
    return incomplete(error instanceof ChainError ? error.message : "RPC could not return the transaction receipt");
  }
  if (!receipt) return incomplete("RPC has no confirmed receipt for the signature");
  const { slot, meta, transaction: raw } = receipt;
  if (!Array.isArray(raw) || raw.length !== 2 || typeof raw[0] !== "string" || raw[1] !== "base64") {
    return incomplete("The receipt does not contain a base64 transaction");
  }
  let legacy: ReturnType<typeof inspectLegacy>;
  try {
    legacy = inspectLegacy(raw[0]);
    if (!legacy.transaction.verifySignatures() || signatureToBase58(legacy.decoded.signatures[0]) !== signature) {
      return incomplete("The receipt transaction signature does not match the reported signature");
    }
  } catch {
    return incomplete("The receipt transaction could not be verified as legacy bytes");
  }
  if (typeof slot !== "number" || !Number.isSafeInteger(slot) || slot < 0) {
    return incomplete("The receipt does not contain a valid slot");
  }
  evidence.slot = slot;
  evidence.rawTransactionBase64 = raw[0];
  evidence.decodedExecutedInstructions = legacy.instructions;
  if (request.network === "devnet") evidence.explorerUrl = `https://explorer.solana.com/tx/${signature}?cluster=devnet`;

  const metadata = record(meta);
  if (!metadata || !(metadata.err === null || typeof metadata.err === "string" || record(metadata.err))) {
    return incomplete("The receipt does not contain a usable execution result");
  }
  evidence.metaErr = sanitizeReceiptError(metadata.err);
  let fee: bigint;
  let before: bigint[];
  let after: bigint[];
  const keys = legacy.decoded.message.staticAccountKeys.map((key) => key.toBase58());
  try {
    fee = safeLamports(metadata.fee);
    if (fee < 1n) throw new Error("Invalid network fee");
    evidence.feeLamports = fee.toString();
    if (!Array.isArray(metadata.preBalances) || !Array.isArray(metadata.postBalances) ||
        metadata.preBalances.length !== keys.length || metadata.postBalances.length !== keys.length ||
        new Set(keys).size !== keys.length) throw new Error("Missing account balances");
    before = metadata.preBalances.map(safeLamports);
    after = metadata.postBalances.map(safeLamports);
  } catch {
    return incomplete("The receipt does not contain safe transaction fees and account balances");
  }
  evidence.accountBalancesBefore = Object.fromEntries(keys.map((key, index) => [key, before[index].toString()]));
  evidence.accountBalancesAfter = Object.fromEntries(keys.map((key, index) => [key, after[index].toString()]));

  const transfers = legacy.instructions.filter((instruction) => instruction.kind === "transfer");
  const transfer = transfers.length === 1 ? transfers[0] : null;
  const isNativeTransfer = transfer !== null && legacy.instructions.every((instruction) => instruction.kind !== "unsupported");
  if (metadata.err !== null || isNativeTransfer) {
    const moved = metadata.err === null && transfer ? parseDecimal(transfer.lamports) : 0n;
    const consistent = keys.every((key, index) => {
      const debited = (index === 0 ? fee : 0n) + (key === transfer?.source ? moved : 0n);
      const credited = key === transfer?.recipient ? moved : 0n;
      return after[index] - before[index] === credited - debited;
    });
    if (!consistent) return incomplete("Transaction balance deltas do not support the execution result");
    evidence.observedTransferLamports = moved.toString();
    if (metadata.err === null && transfer) evidence.observedRecipient = transfer.recipient;
  }

  evidence.commitment = "confirmed";
  if (await sha256(legacy.message) !== request.messageDigest) {
    evidence.bindingReasons.push("The signed transaction message differs from the prepared message");
  }
  try {
    requireSupportedTransfer(legacy, limits);
  } catch {
    evidence.bindingReasons.push("The signed transaction exceeds the supported instruction or account limits");
  }
  if (fee > validateLimits(limits).fee) evidence.bindingReasons.push("The actual network fee exceeds test limits");
  evidence.messageBinding = evidence.bindingReasons.length ? "MISMATCH" : "EXACT";
  return evidence;
}

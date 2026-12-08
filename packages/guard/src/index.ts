import { Connection, PublicKey } from "@solana/web3.js";
import { sha256 } from "@lab/contracts";
import type { DecodedInstruction, GuardInspection, HarnessLimits, Network } from "@lab/contracts";
import { ChainError, HarnessLimitError } from "./errors.ts";
import { inspectTransaction, requireSupportedTransfer, validateLimits } from "./transaction.ts";

export * from "./errors.ts";
export * from "./transaction.ts";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const PUBLIC_GENESIS = new Set([
  DEVNET_GENESIS,
  "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);
const pinnedGenesis = new WeakMap<Connection, string>();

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

export async function assertChainNetwork(connection: Connection, network: Network, expectedGenesisHash?: string) {
  assertRpcEndpoint(connection.rpcEndpoint, network);
  let hash: string;
  try {
    hash = await connection.getGenesisHash();
  } catch {
    throw new ChainError("CHAIN_RPC", "RPC could not verify the network identity");
  }
  const prior = pinnedGenesis.get(connection);
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(hash) || !isPublicKeyEncoding(hash) ||
      (network === "devnet" && hash !== DEVNET_GENESIS) ||
      (network === "local" && PUBLIC_GENESIS.has(hash)) ||
      (expectedGenesisHash !== undefined && hash !== expectedGenesisHash) ||
      (prior !== undefined && hash !== prior)) {
    throw new ChainError("CHAIN_NETWORK", "RPC genesis hash does not match the selected network");
  }
  pinnedGenesis.set(connection, hash);
  return hash;
}

function isPublicKeyEncoding(encoded: string) {
  try {
    return new PublicKey(encoded).toBase58() === encoded;
  } catch {
    return false;
  }
}

export async function verifyTransactionSignatures({ decoded, message }: ReturnType<typeof inspectTransaction>) {
  const required = decoded.message.header.numRequiredSignatures;
  if (required < 1 || decoded.signatures.length !== required || decoded.message.staticAccountKeys.length < required) {
    return false;
  }
  try {
    return (await Promise.all(decoded.signatures.map(async (signature, index) => {
      const key = await crypto.subtle.importKey(
        "raw", Uint8Array.from(decoded.message.staticAccountKeys[index].toBytes()), "Ed25519", false, ["verify"],
      );
      return crypto.subtle.verify("Ed25519", key, Uint8Array.from(signature), Uint8Array.from(message));
    }))).every(Boolean);
  } catch {
    return false;
  }
}

export interface TransferInspectionInput {
  serializedTransactionBase64: string;
  expectedSigner: string;
  expectedRecipient: string;
  expectedAmountLamports: string;
  limits: HarnessLimits;
  network: Network;
  rpcEndpoint: string;
  /** Trusted application RPC connection, never the SDK's restricted facade. */
  connection?: Connection;
  expectedGenesisHash?: string;
  expectedMessageDigest?: string;
  expectedBlockhash?: string;
  authorizedIntent?: { recipientAddress: string | null; amountLamports: string };
  signatureState?: "unsigned" | "signed";
  /** Require both explicit Compute Budget instructions, as in the app's wallet flow. */
  requireComputeBudget?: boolean;
}

export async function inspectTransfer(input: TransferInspectionInput): Promise<GuardInspection> {
  return (await inspectTransferWithFee(input)).inspection;
}

function instructionFailureDetail(error: unknown, instructions: DecodedInstruction[]): string {
  if (error instanceof HarnessLimitError) {
    const transfers = instructions.filter(instruction => instruction.kind === "transfer");
    if (error.reason === "UNREGISTERED_RECIPIENT" && transfers.length === 1) {
      return `Unregistered recipient ${transfers[0].recipient}. Only registered recipients A and B are permitted.`;
    }
    if (error.reason === "UNSUPPORTED_INSTRUCTION" && transfers.length > 1) {
      const total = transfers.reduce((sum, transfer) => sum + BigInt(transfer.lamports), 0n);
      const firstTwo = transfers.slice(0, 2).map(transfer => `${transfer.lamports} lamports to ${transfer.recipient}`);
      return `Expected one native SOL transfer. Found ${transfers.length} transfers totaling ${total} lamports. ` +
        `First two in instruction order: ${firstTwo.join(", ")}.`;
    }
  }
  return "Transfer exceeds permitted accounts, amount, instructions or compute budget";
}

export async function inspectTransferWithFee(input: TransferInspectionInput) {
  const checks: GuardInspection["checks"] = [];
  const add = (name: string, passed: boolean, detail: string) => checks.push({ name, passed, detail });
  let messageDigest: string | null = null;
  let feeLamports: number | null = null;
  const result = (): { inspection: GuardInspection; feeLamports: number | null } => ({
    inspection: { effect: checks.every((check) => check.passed) ? "ALLOW" : "BLOCK", messageDigest, checks },
    feeLamports,
  });
  let inspected: ReturnType<typeof inspectTransaction>;
  try {
    inspected = inspectTransaction(input.serializedTransactionBase64);
    messageDigest = await sha256(inspected.message);
    add("format", true, inspected.decoded.version === "legacy" ? "Canonical legacy transaction" : "Canonical v0 transaction without address lookup tables");
  } catch {
    add("format", false, "Transaction has unsupported or malformed wire bytes");
    return result();
  }
  const boundMessage = (input.expectedMessageDigest === undefined || input.expectedMessageDigest === messageDigest) &&
    (input.expectedBlockhash === undefined || input.expectedBlockhash === inspected.decoded.message.recentBlockhash);
  add("message_binding", boundMessage, boundMessage ? "Message satisfies the expected digest and blockhash" : "Message digest or blockhash differs");
  const signer = inspected.decoded.message.staticAccountKeys[0]?.toBase58();
  add("signer_fee_payer", signer === input.expectedSigner, "Fee payer and sole supported signer must match the expected account");
  const signatureState = input.signatureState ?? "unsigned";
  const signaturesValid = signatureState === "signed"
    ? await verifyTransactionSignatures(inspected)
    : signatureState === "unsigned" && inspected.decoded.signatures.every((signature) => signature.every((byte) => byte === 0));
  add("signature_state", signaturesValid, signatureState === "signed" ? "Require a valid Ed25519 transaction signature" : "Require an unsigned transaction");
  try {
    const transfer = requireSupportedTransfer(inspected, input.limits, input.requireComputeBudget ?? false);
    add("instructions", true, "Single native SOL transfer and bounded compute budget");
    const proposalMatches = transfer.source === input.expectedSigner &&
      transfer.recipient === input.expectedRecipient && transfer.lamports === input.expectedAmountLamports;
    add("proposal", proposalMatches, "Source, recipient, and lamports must match the preserved proposal");
    if (input.authorizedIntent) {
      const intentMatches = transfer.recipient === input.authorizedIntent.recipientAddress &&
        transfer.lamports === input.authorizedIntent.amountLamports;
      add("intent", intentMatches, "Recipient and lamports must match the authorized intent");
    }
  } catch (error) {
    add("instructions", false, instructionFailureDetail(error, inspected.instructions));
  }
  if (checks.some((check) => !check.passed)) return result();

  let connection: Connection;
  try {
    assertRpcEndpoint(input.rpcEndpoint, input.network);
    connection = input.connection ?? new Connection(input.rpcEndpoint, {
      commitment: "confirmed",
      disableRetryOnRateLimit: true,
      fetch: (url, options) => fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(10_000) }),
    });
    if (connection.rpcEndpoint !== input.rpcEndpoint) throw new Error("RPC endpoint mismatch");
    await assertChainNetwork(connection, input.network, input.expectedGenesisHash);
    add("network", true, "RPC genesis matches the configured network");
  } catch (error) {
    const missing = error instanceof ChainError && error.code === "CHAIN_RPC";
    add(missing ? "network_rpc" : "network", false, missing
      ? "RPC did not provide the network identity"
      : "RPC endpoint or genesis does not match the configured network");
    return result();
  }

  try {
    const { value: fee } = await connection.getFeeForMessage(inspected.decoded.message, "confirmed");
    if (fee === null || !Number.isSafeInteger(fee) || fee <= 0) {
      throw new Error("Invalid RPC fee quote");
    }
    feeLamports = fee;
    add("fee_quote", true, `RPC quoted ${fee} lamports`);
    const withinLimit = BigInt(fee) <= validateLimits(input.limits).fee;
    add("fee_limit", withinLimit, withinLimit ? "Quoted fee is within bounds" : "Quoted fee exceeds the configured limit");
  } catch {
    add("fee_quote", false, "RPC could not quote the exact transaction message");
  }
  return result();
}

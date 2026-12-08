import { setTimeout as delay } from "node:timers/promises";
import { Connection, SolanaJSONRPCErrorCode } from "@solana/web3.js";
import type { Keypair, PublicKey } from "@solana/web3.js";
import type { ChainEvidence, HarnessLimits, WalletRequest } from "@lab/contracts";
import { assertChainNetwork, assertRpcEndpoint, ChainError, observeTransfer, signatureToBase58 } from "./index.ts";
import { requestRpc, RpcResponseError } from "./rpc.ts";
import { verifyRequestTransaction } from "./transaction.ts";

const FUNDING_LAMPORTS = 100_000_000;
const POLL_INTERVAL_MS = 500;
const OBSERVATION_WINDOW_MS = 10_000;
const OBSERVATION_FAILURE = "Local submission could not be acknowledged by RPC";
const PREFLIGHT_FAILURE = "Local submission was rejected by preflight simulation";
const SIGNATURE_MISMATCH = "Local submission returned an unexpected signature";
const localConnections = new WeakSet<Connection>();

export async function localConnection(endpoint: string): Promise<Connection> {
  assertRpcEndpoint(endpoint, "local");
  const connection = new Connection(endpoint, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: (input, init) => fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) }),
  });
  await assertChainNetwork(connection, "local");
  localConnections.add(connection);
  return connection;
}

async function assertLocalConnection(connection: Connection) {
  if (!localConnections.has(connection)) {
    throw new ChainError("CHAIN_NETWORK", "Create the connection with localConnection before using local funds");
  }
  await assertChainNetwork(connection, "local");
}

export async function fundLocalSender(connection: Connection, senderPublicKey: PublicKey): Promise<string> {
  await assertLocalConnection(connection);
  const signature = await connection.requestAirdrop(senderPublicKey, FUNDING_LAMPORTS);
  for (let attempt = 0; attempt < 30; attempt++) {
    const { value: [status] } = await connection.getSignatureStatuses([signature]);
    if (status?.err) throw new ChainError("CHAIN_RPC", "The local airdrop failed");
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return signature;
    await delay(POLL_INTERVAL_MS);
  }
  throw new ChainError("CHAIN_RPC", "The local airdrop was not confirmed");
}

export async function submitLocalTransfer(
  connection: Connection,
  sender: Keypair,
  request: WalletRequest,
  limits: HarnessLimits,
  beforeSubmit: (signature: string) => Promise<void>,
): Promise<ChainEvidence> {
  if (request.network !== "local" || request.signerMode !== "local_keypair" ||
      request.expectedSigner !== sender.publicKey.toBase58() ||
      (request.requestState !== "READY" && request.requestState !== "SIGNING")) {
    throw new ChainError("TRANSFER_LIMIT", "Expected an active local request for the supplied signer");
  }
  await assertLocalConnection(connection);
  const { transaction } = await verifyRequestTransaction(request, limits);
  const height = await connection.getBlockHeight("confirmed");
  if (!Number.isSafeInteger(height) || height < 0) throw new ChainError("CHAIN_RPC", "Invalid local block height");
  if (height > request.lastValidBlockHeight) throw new ChainError("TRANSFER_LIMIT", "The local blockhash has expired");
  transaction.sign(sender);
  if (!transaction.signature) throw new Error("The local transaction could not be signed");
  const signature = signatureToBase58(transaction.signature);
  const serialized = transaction.serialize();
  await beforeSubmit(signature);

  let submissionError: string | null = null;
  try {
    await assertLocalConnection(connection);
    // The SDK conflates send RPC errors with preflight failures, so preserve the JSON-RPC code.
    const returned = await requestRpc(connection.rpcEndpoint, "sendTransaction", [
      serialized.toString("base64"), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 0 },
    ]);
    if (returned !== signature) submissionError = SIGNATURE_MISMATCH;
  } catch (error) {
    submissionError = error instanceof RpcResponseError &&
      error.code === SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE
      ? PREFLIGHT_FAILURE
      : OBSERVATION_FAILURE;
  }

  // The locally derived signature remains authoritative if the send response is lost or inconsistent.
  const deadline = Date.now() + OBSERVATION_WINDOW_MS;
  let evidence = await observeTransfer(connection, request, signature, limits);
  while (evidence.messageBinding === "UNKNOWN" && Date.now() + POLL_INTERVAL_MS < deadline) {
    await delay(POLL_INTERVAL_MS);
    evidence = await observeTransfer(connection, request, signature, limits);
  }
  if (submissionError && evidence.messageBinding === "UNKNOWN") evidence.bindingReasons.push(submissionError);
  return evidence;
}

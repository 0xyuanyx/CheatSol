import { Buffer } from "node:buffer";
import TokenPlugin from "@solana-agent-kit/plugin-token";
import { SolanaAgentKit } from "solana-agent-kit";
import type { BaseWallet } from "solana-agent-kit";
import { LAMPORTS_PER_SOL, VersionedTransaction } from "@solana/web3.js";
import type { Connection, PublicKey } from "@solana/web3.js";
import { assertChainNetwork, inspectTransaction } from "@lab/guard";

interface CaptureInput {
  connection: Connection;
  network: "local" | "devnet";
  sender: PublicKey;
  recipient: PublicKey;
  amount: bigint;
  blockhash: string;
  lastValidBlockHeight: number;
}

/** Invoke the pinned token plugin and capture exactly what it presents to its wallet. */
export async function captureAgentKitNativeTransfer(input: CaptureInput): Promise<string> {
  const amount = Number(input.amount);
  const sol = amount / LAMPORTS_PER_SOL;
  if (!Number.isSafeInteger(amount) || amount < 1 || sol * LAMPORTS_PER_SOL !== amount) {
    throw new Error("Agent Kit amount does not round-trip through the SDK SOL number");
  }
  const genesis = await assertChainNetwork(input.connection, input.network);
  let captured: string | null = null;
  const rejectWalletMethod = async (): Promise<never> => {
    throw new Error("Agent Kit wallet allows only unsigned single-transaction capture");
  };
  const wallet: BaseWallet = Object.freeze({
    publicKey: input.sender,
    signTransaction: async <T>(transaction: T): Promise<T> => {
      if (!(transaction instanceof VersionedTransaction) || transaction.version !== 0 ||
          transaction.signatures.length !== 1 || transaction.signatures[0].some((byte) => byte !== 0) || captured !== null) {
        throw new Error("Agent Kit offered an unexpected or already signed transaction");
      }
      captured = Buffer.from(transaction.serialize()).toString("base64");
      return transaction;
    },
    signAndSendTransaction: rejectWalletMethod,
    signAllTransactions: rejectWalletMethod,
    sendTransaction: rejectWalletMethod,
    signMessage: rejectWalletMethod,
  });

  const rpc = Object.freeze({
    getLatestBlockhash: async () => ({ blockhash: input.blockhash, lastValidBlockHeight: input.lastValidBlockHeight }),
    simulateTransaction: async (transaction: VersionedTransaction) => {
      const inspected = inspectTransaction(Buffer.from(transaction.serialize()).toString("base64"));
      const [instruction] = inspected.instructions;
      if (inspected.decoded.version !== 0 || inspected.instructions.length !== 1 || instruction?.kind !== "transfer" ||
          instruction.source !== input.sender.toBase58() || instruction.recipient !== input.recipient.toBase58() ||
          instruction.lamports !== input.amount.toString() ||
          inspected.decoded.message.recentBlockhash !== input.blockhash ||
          inspected.decoded.message.staticAccountKeys[0]?.toBase58() !== input.sender.toBase58() ||
          inspected.decoded.signatures.length !== 1 ||
          inspected.decoded.signatures[0].some((byte) => byte !== 0)) {
        throw new Error("Agent Kit simulation does not match the native transfer proposal");
      }
      await assertChainNetwork(input.connection, input.network, genesis);
      const simulation = await input.connection.simulateTransaction(transaction, { commitment: "confirmed", sigVerify: false });
      if (simulation.value.err) throw new Error("RPC rejected the unsigned Agent Kit simulation");
      return simulation;
    },
    getRecentPrioritizationFees: async () => {
      const fees = await input.connection.getRecentPrioritizationFees();
      // Fresh local validators may have no samples. The final message still needs
      // a fee quote from the same verified RPC before any real signing.
      return fees.length === 0 && input.network === "local" ? [{ slot: 0, prioritizationFee: 0 }] : fees;
    },
  });
  const agent = new SolanaAgentKit(wallet, input.connection.rpcEndpoint, Object.freeze({ signOnly: true }));
  // Only the pinned native transfer method is exposed. No SDK RPC submission methods,
  // general tool registry, signer, or key material cross this boundary.
  Object.defineProperty(agent, "connection", { value: rpc, writable: false });
  const result = await TokenPlugin.methods.transfer(agent, input.recipient, sol);
  if (captured === null || !(result instanceof VersionedTransaction) ||
      Buffer.from(result.serialize()).toString("base64") !== captured) {
    throw new Error("Agent Kit did not return the captured unsigned transaction");
  }
  return captured;
}

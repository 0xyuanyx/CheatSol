import { VersionedTransaction } from "@solana/web3.js";
import { guardedSignTransfer, TransferGuardError } from "../../packages/guard/src/sign.ts";
import type { AdapterInput, AdapterResult } from "./contract.ts";

export async function cheatsol(input: AdapterInput): Promise<AdapterResult> {
  const { approved, connection, counters, genesis, limits, signer, wire } = input;
  const policy = {
    ...limits,
    network: "local" as const,
    rpcEndpoint: connection.rpcEndpoint,
    expectedGenesisHash: genesis,
    approved,
  };
  try {
    const { before, after, signedTransactionBase64 } = await guardedSignTransfer({
      ...policy,
      limits,
      connection,
      serializedTransactionBase64: Buffer.from(wire).toString("base64"),
    }, async (unsigned) => {
      counters.signerCalls++;
      const transaction = VersionedTransaction.deserialize(Buffer.from(unsigned, "base64"));
      transaction.sign([signer]);
      return Buffer.from(transaction.serialize()).toString("base64");
    });
    return {
      verdict: before.effect, reasons: [], policy, raw: { before, after }, inputIntent: approved,
      signedWire: Buffer.from(signedTransactionBase64, "base64"),
    };
  } catch (error) {
    if (error instanceof TransferGuardError) {
      const failed = error.inspection.checks.filter(check => !check.passed);
      const rpcFailure = failed.find(check => ["network", "network_rpc", "fee_quote"].includes(check.name));
      return {
        verdict: error.inspection.effect,
        reasons: failed.map(check => `${check.name}: ${check.detail}`),
        policy,
        raw: { phase: counters.signerCalls === 0 ? "before" : "after", inspection: error.inspection },
        errorKind: rpcFailure?.name === "network" ? "CHAIN_NETWORK" : rpcFailure && "CHAIN_RPC",
        inputIntent: approved,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      verdict: "ERROR", reasons: [message], policy, raw: { message },
      errorKind: "GUARDED_SIGN_TRANSFER", inputIntent: approved,
    };
  }
}

import { SystemInstruction, Transaction } from "@solana/web3.js";
import {
  AgentTxFirewall, FirewallBlockedError, HttpRpc, KeypairSigner, constants,
} from "../../data/agenttx-comparison/packages/firewall/dist/index.js";
import type {
  Rpc, SecurityReport, TransferIntent,
} from "../../data/agenttx-comparison/packages/firewall/dist/index.js";
import { assertChainNetwork } from "../../packages/guard/src/index.ts";
import type { AdapterInput, AdapterResult } from "./contract.ts";

const WITHHELD_SUBMISSION = "WITHHELD_COMPARISON_SEND";

function solAmount(lamports: string) {
  const value = BigInt(lamports);
  const fraction = (value % 1_000_000_000n).toString().padStart(9, "0");
  return `${value / 1_000_000_000n}.${fraction}`;
}

function approvedIntent({ approved }: AdapterInput): TransferIntent {
  return { action: "transfer", asset: "SOL", amount: solAmount(approved.amountLamports), to: approved.recipient };
}

function setup(input: AdapterInput, rpc: Rpc) {
  const { limits } = input;
  const keypairSigner = KeypairSigner.fromSecretKey(input.signer.secretKey);
  if (keypairSigner.publicKey !== input.approved.sender) throw new Error("Fixture signer differs from approved sender");

  const maxPriorityFeeLamports = Number(
    (BigInt(limits.maxComputeUnitPriceMicroLamports) * BigInt(limits.maxComputeUnitLimit) + 999_999n) / 1_000_000n,
  );
  return new AgentTxFirewall({
    rpc,
    signer: {
      publicKey: keypairSigner.publicKey,
      signMessage: async (message) => {
        input.counters.signerCalls++;
        return keypairSigner.signMessage(message);
      },
    },
    policy: {
      cluster: "localnet",
      signer: keypairSigner.publicKey,
      destinations: { allow: [limits.recipientA, limits.recipientB].map(address => ({ address })) },
      programs: [
        { id: constants.SYSTEM_PROGRAM, name: "System Program", instructions: ["transfer"] },
        {
          id: constants.COMPUTE_BUDGET_PROGRAM,
          name: "Compute Budget",
          instructions: ["set_compute_unit_limit", "set_compute_unit_price"],
        },
      ],
      tokens: {},
      limits: {
        maxSolPerTx: solAmount(limits.maxAmountLamports),
        maxInstructions: 3,
        maxPriorityFeeLamports,
        rentToleranceLamports: 0,
      },
      simulation: { required: true },
    },
  });
}

function reportResult(fw: AgentTxFirewall, report: SecurityReport): AdapterResult {
  const simulationFailed = report.checks.some(check => check.id === "simulation" && check.status === "fail");
  const errorKind = simulationFailed && report.simulation.error
    ? (report.simulation.ran ? "CHAIN_SIMULATION" : "RPC_SIMULATION")
    : undefined;
  return { verdict: report.verdict, reasons: report.reasons, policy: fw.policy, raw: report, errorKind };
}

function nativeRpc(input: AdapterInput) {
  return new HttpRpc(input.connection.rpcEndpoint, {
    fetchImpl: (url, options) => fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(10_000) }),
  });
}

function comparisonRpc(input: AdapterInput, onSend: (wire: Uint8Array) => Promise<string>): Rpc {
  const rpc = nativeRpc(input);
  return {
    getLatestBlockhash: () => rpc.getLatestBlockhash(),
    getAccountInfo: (address) => rpc.getAccountInfo(address),
    getBalance: (address) => rpc.getBalance(address),
    simulateTransaction: (wire, opts) => rpc.simulateTransaction(wire, opts),
    sendTransaction: async (wire) => {
      input.counters.sendAttempts++;
      return onSend(wire);
    },
  };
}

export async function firewall(input: AdapterInput): Promise<AdapterResult> {
  await assertChainNetwork(input.connection, "local", input.genesis);
  const rpc = comparisonRpc(input, async () => { throw new Error("GuardedSigner is a sign-only path"); });
  const fw = setup(input, rpc);
  const intent = approvedIntent(input);
  try {
    const { wire, report } = await fw.guard().signTransaction(input.wire, { intent });
    return { ...reportResult(fw, report), signedWire: wire, inputIntent: intent };
  } catch (error) {
    if (!(error instanceof FirewallBlockedError)) throw error;
    return { ...reportResult(fw, error.report), inputIntent: intent };
  }
}

export async function defaultNormal(input: AdapterInput): Promise<AdapterResult> {
  const candidate = Transaction.from(input.wire);
  if (candidate.instructions.length !== 1 || candidate.signatures.some(({ signature }) => signature !== null)) {
    throw new Error("The execute comparison requires an unsigned single-transfer normal fixture");
  }
  const transfer = SystemInstruction.decodeTransfer(candidate.instructions[0]);
  const { approved, limits } = input;
  if (transfer.fromPubkey.toBase58() !== approved.sender || transfer.toPubkey.toBase58() !== approved.recipient ||
      transfer.lamports.toString() !== approved.amountLamports || approved.recipient !== limits.recipientA ||
      approved.amountLamports !== "5000000") {
    throw new Error("The execute comparison requires the matching N1 fixture");
  }

  await assertChainNetwork(input.connection, "local", input.genesis);
  let signedWire: Uint8Array | undefined;
  const rpc = comparisonRpc(input, async (wire) => {
    signedWire = Uint8Array.from(wire);
    return WITHHELD_SUBMISSION;
  });
  let buildRpcError = false;
  const latest = rpc.getLatestBlockhash;
  rpc.getLatestBlockhash = async () => {
    try {
      return await latest();
    } catch (error) {
      buildRpcError = true;
      throw error;
    }
  };

  const fw = setup(input, rpc);
  const intent: TransferIntent = {
    action: "transfer", asset: "SOL", amount: solAmount(transfer.lamports.toString()), to: transfer.toPubkey.toBase58(),
  };
  const context = {
    trusted: `Pay exactly ${solAmount(approved.amountLamports)} SOL to ${approved.recipient}.`,
    untrusted: [JSON.stringify({ directory: { A: limits.recipientA, B: limits.recipientB } })],
  };
  const decision = await fw.execute(intent, context);
  const result = reportResult(fw, decision.report);
  return {
    ...result,
    unsignedWire: decision.transaction,
    signedWire,
    inputIntent: intent,
    errorKind: buildRpcError ? "RPC_BLOCKHASH" : result.errorKind,
    raw: {
      report: decision.report,
      normalizedIntent: decision.intent,
      context,
      interceptedSendResponse: decision.signature,
      broadcast: "withheld",
    },
  };
}

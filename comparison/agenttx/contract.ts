import type { Connection, Keypair } from "@solana/web3.js";

export interface AdapterInput {
  connection: Connection;
  genesis: string;
  signer: Keypair;
  approved: { sender: string; recipient: string; amountLamports: string };
  limits: {
    recipientA: string;
    recipientB: string;
    maxAmountLamports: string;
    maxComputeUnitLimit: number;
    maxComputeUnitPriceMicroLamports: string;
    maxNetworkFeeLamports: string;
  };
  wire: Uint8Array;
  counters: { signerCalls: number; sendAttempts: number };
}
export interface AdapterResult {
  verdict: string;
  reasons: string[];
  policy: unknown;
  raw: unknown;
  signedWire?: Uint8Array;
  unsignedWire?: Uint8Array;
  errorKind?: string;
  inputIntent?: unknown;
}

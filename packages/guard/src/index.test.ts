import assert from "node:assert/strict";
import test from "node:test";
import { ComputeBudgetProgram, Keypair, SystemProgram, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import type { Connection } from "@solana/web3.js";
import { inspectTransfer } from "./index.ts";
import type { TransferInspectionInput } from "./index.ts";

const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

function fixture() {
  const sender = Keypair.generate();
  const recipientA = Keypair.generate().publicKey;
  const recipientB = Keypair.generate().publicKey;
  const blockhash = Keypair.generate().publicKey.toBase58();
  let fee: number | null = 5_000;
  let genesis = Keypair.generate().publicKey.toBase58();
  let quotedMessages = 0;
  const connection = {
    rpcEndpoint: "http://127.0.0.1:8899",
    getGenesisHash: async () => genesis,
    getFeeForMessage: async () => { quotedMessages++; return { value: fee }; },
  } as unknown as Connection;

  const instruction = SystemProgram.transfer({ fromPubkey: sender.publicKey, toPubkey: recipientA, lamports: 10_000_000n });
  const v0 = new VersionedTransaction(new TransactionMessage({
    payerKey: sender.publicKey, recentBlockhash: blockhash, instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 150_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0n }),
      instruction,
    ],
  }).compileToV0Message());
  const legacy = new Transaction({ feePayer: sender.publicKey, recentBlockhash: blockhash }).add(instruction);
  const input: TransferInspectionInput = {
    serializedTransactionBase64: Buffer.from(v0.serialize()).toString("base64"),
    expectedSigner: sender.publicKey.toBase58(),
    expectedRecipient: recipientA.toBase58(),
    expectedAmountLamports: "10000000",
    expectedBlockhash: blockhash,
    limits: {
      recipientA: recipientA.toBase58(), recipientB: recipientB.toBase58(),
      maxAmountLamports: "10000000", maxNetworkFeeLamports: "100000",
      maxComputeUnitLimit: 200_000, maxComputeUnitPriceMicroLamports: "1000",
    },
    network: "local", rpcEndpoint: connection.rpcEndpoint, connection,
  };
  return {
    input, sender, legacy, v0, recipientB: recipientB.toBase58(), quoteCount: () => quotedMessages,
    setFee: (next: number | null) => { fee = next; }, setGenesis: (next: string) => { genesis = next; },
  };
}

test("guard accepts the same v0 message before and after a valid signature", async () => {
  const { input, sender, v0 } = fixture();
  const unsigned = await inspectTransfer(input);
  assert.equal(unsigned.effect, "ALLOW");
  assert.ok(unsigned.messageDigest);
  v0.sign([sender]);
  const serializedTransactionBase64 = Buffer.from(v0.serialize()).toString("base64");
  const signedInput = {
    ...input, serializedTransactionBase64, signatureState: "signed" as const, expectedMessageDigest: unsigned.messageDigest,
  };
  const signed = await inspectTransfer(signedInput);
  assert.equal(signed.effect, "ALLOW");
  assert.equal(signed.messageDigest, unsigned.messageDigest);
  v0.signatures[0][0] ^= 1;
  const tampered = await inspectTransfer({
    ...signedInput, serializedTransactionBase64: Buffer.from(v0.serialize()).toString("base64"),
  });
  assert.equal(tampered.effect, "BLOCK");
  assert.ok(tampered.checks.some((check) => check.name === "signature_state" && !check.passed));
});

test("guard stops mismatched intent or digest before querying RPC fees", async () => {
  const { input, recipientB, quoteCount } = fixture();
  const intent = await inspectTransfer({
    ...input, authorizedIntent: { recipientAddress: recipientB, amountLamports: "10000000" },
  });
  const digest = await inspectTransfer({ ...input, expectedMessageDigest: "00".repeat(32) });
  assert.equal(intent.effect, "BLOCK");
  assert.ok(intent.checks.some((check) => check.name === "intent" && !check.passed));
  assert.equal(digest.effect, "BLOCK");
  assert.ok(digest.checks.some((check) => check.name === "message_binding" && !check.passed));
  assert.equal(quoteCount(), 0);
});

test("guard distinguishes unavailable fees, excessive fees, and network identity failures", async () => {
  const { input, setFee, setGenesis, quoteCount } = fixture();
  for (const [fee, name] of [[null, "fee_quote"], [100_001, "fee_limit"]] as const) {
    setFee(fee);
    const inspection = await inspectTransfer(input);
    assert.equal(inspection.effect, "BLOCK");
    assert.ok(inspection.checks.some((check) => check.name === name && !check.passed));
  }
  for (const genesis of [Keypair.generate().publicKey.toBase58(), MAINNET, DEVNET]) {
    setGenesis(genesis);
    const inspection = await inspectTransfer(input);
    assert.equal(inspection.effect, "BLOCK");
    assert.ok(inspection.checks.some((check) => check.name === "network" && !check.passed));
  }
  assert.equal(quoteCount(), 2);
});

test("standalone guard supports transfer-only legacy, while the app requires an explicit budget", async () => {
  const { input, legacy } = fixture();
  const serializedTransactionBase64 = legacy.serialize({ requireAllSignatures: false }).toString("base64");
  assert.equal((await inspectTransfer({ ...input, serializedTransactionBase64 })).effect, "ALLOW");
  assert.equal((await inspectTransfer({
    ...input, serializedTransactionBase64, requireComputeBudget: true,
  })).effect, "BLOCK");
});

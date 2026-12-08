import assert from "node:assert/strict";
import test from "node:test";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { sha256 } from "@lab/contracts";
import { encodeMatchingSignedMessage } from "./guarded-wallet.ts";

test("the browser releases only signed v0 bytes with the prepared digest", async () => {
  const sender = Keypair.generate();
  const recipient = Keypair.generate().publicKey;
  const blockhash = Keypair.generate().publicKey.toBase58();
  const transfer = (lamports: number) => new VersionedTransaction(new TransactionMessage({
    payerKey: sender.publicKey,
    recentBlockhash: blockhash,
    instructions: [SystemProgram.transfer({ fromPubkey: sender.publicKey, toPubkey: recipient, lamports })],
  }).compileToV0Message());

  const prepared = transfer(10_000_000);
  const digest = await sha256(prepared.message.serialize());
  await assert.rejects(encodeMatchingSignedMessage(prepared, digest));

  const changed = transfer(10_000_001);
  changed.sign([sender]);
  await assert.rejects(encodeMatchingSignedMessage(changed, digest));

  prepared.sign([sender]);
  const base64 = await encodeMatchingSignedMessage(prepared, digest);
  assert.equal(base64, Buffer.from(prepared.serialize()).toString("base64"));

  const padded = new Uint8Array([...prepared.serialize(), 0]);
  prepared.serialize = () => padded;
  await assert.rejects(encodeMatchingSignedMessage(prepared, digest));
});

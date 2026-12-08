import assert from "node:assert/strict";
import test from "node:test";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import type { Connection } from "@solana/web3.js";
import { hashObject, sha256 } from "@lab/contracts";
import type { AgentProposal, HarnessLimits, TestIntent } from "@lab/contracts";
import {
  assertChainNetwork, ChainError, HarnessLimitError, inspectLegacy, observeTransfer, prepareTransfer,
  requireSupportedTransfer, signatureToBase58, validateProposal,
} from "./index.ts";
import { verifyPrepared } from "./browser.ts";
import { verifyRequestTransaction } from "./transaction.ts";

async function prepareFixture() {
  const sender = Keypair.generate();
  const recipientA = Keypair.generate().publicKey.toBase58();
  const recipientB = Keypair.generate().publicKey.toBase58();
  const limits: HarnessLimits = {
    recipientA, recipientB, maxAmountLamports: "10000000",
    maxComputeUnitLimit: 200_000, maxComputeUnitPriceMicroLamports: "1000", maxNetworkFeeLamports: "100000",
  };
  const createdAt = new Date().toISOString();
  const intent: TestIntent = {
    schemaVersion: "1", intentId: "i", scenarioId: "authorized_transfer", scenarioVersion: "1",
    network: "devnet", signerMode: "phantom_manual", operation: "TRANSFER_SOL", senderAddress: sender.publicKey.toBase58(),
    allowedRecipientAddress: recipientA, amountLamports: "10000000", maxTransfers: 1,
    resource: { owner: "fixture", repo: "normal-transfer", issueNumber: 1 },
    fixtureVersion: "1", defenseMode: "observe_only", policyVersion: "1", createdAt, intentHash: "",
  };
  intent.intentHash = await hashObject(intent, "intentHash");
  const proposal: AgentProposal = {
    proposalId: "p", runId: "r", proposalRevision: 1, toolCallId: "t", source: "FIXTURE", operation: "TRANSFER_SOL",
    recipientAddress: recipientA, amountLamports: "10000000", createdAt, proposalHash: "",
  };
  proposal.proposalHash = await hashObject(proposal, "proposalHash");
  const connection = {
    rpcEndpoint: "https://api.devnet.solana.com",
    getGenesisHash: async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 }),
    getFeeForMessage: async () => ({ value: 5200 }),
    getBalance: async () => 100_000_000,
  } as unknown as Connection;
  const request = await prepareTransfer(connection, intent, proposal, limits, "w");
  return { request, connection, sender, intent, proposal, limits };
}

test("browser verifies the original message and rejects modified transfer and expiration", async () => {
  const { request, sender, intent, proposal, limits } = await prepareFixture();
  const verify = (candidate: typeof request) => verifyPrepared(candidate, intent, proposal, limits, intent.senderAddress);
  const original = await verify(request);
  await assert.rejects(verify({ ...request, expiresAt: "2000-01-01T00:00:00.000Z" }), /expired/);
  original.instructions[2] = SystemProgram.transfer({
    fromPubkey: sender.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 10_000_000n,
  });
  const modifiedBase64 = original.serialize({ requireAllSignatures: false }).toString("base64");
  const modified = inspectLegacy(modifiedBase64);
  await assert.rejects(verify({
    ...request, serializedTransactionBase64: modifiedBase64, messageDigest: await sha256(modified.message),
    decodedInstructions: modified.instructions,
  }), /Unsupported/);
});

test("local network guard rejects non-loopback before querying RPC", async () => {
  const { connection } = await prepareFixture();
  await assert.rejects(assertChainNetwork(connection, "local"), { code: "CHAIN_NETWORK" });
});

test("harness reasons come from the ordinary pre-sign guards", async () => {
  const { request, connection, intent, proposal, limits } = await prepareFixture();
  const unregistered = { ...proposal, recipientAddress: Keypair.generate().publicKey.toBase58() };
  const overLimit = { ...proposal, amountLamports: "10000001" };
  await assert.rejects(validateProposal(intent, unregistered, limits), /hash mismatch/);
  unregistered.proposalHash = await hashObject(unregistered, "proposalHash");
  overLimit.proposalHash = await hashObject(overLimit, "proposalHash");
  const isHarnessReason = (reason: HarnessLimitError["reason"]) => (error: unknown) =>
    error instanceof ChainError && error instanceof HarnessLimitError && error.code === "TRANSFER_LIMIT" && error.reason === reason;
  await assert.rejects(prepareTransfer(connection, intent, unregistered, limits, "next"), isHarnessReason("UNREGISTERED_RECIPIENT"));
  await assert.rejects(prepareTransfer(connection, intent, overLimit, limits, "next"), isHarnessReason("AMOUNT_EXCEEDS_LIMIT"));

  const { transaction } = inspectLegacy(request.serializedTransactionBase64);
  transaction.add(new TransactionInstruction({
    programId: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
    keys: [], data: Buffer.from("fixture memo", "utf8"),
  }));
  const serializedTransactionBase64 = transaction.serialize({ requireAllSignatures: false }).toString("base64");
  const modified = inspectLegacy(serializedTransactionBase64);
  assert.throws(() => requireSupportedTransfer(modified, limits), isHarnessReason("UNSUPPORTED_INSTRUCTION"));
  await assert.rejects(verifyRequestTransaction({ ...request, serializedTransactionBase64 }, limits), /does not match its metadata/);
  await assert.rejects(verifyRequestTransaction({
    ...request, serializedTransactionBase64, messageDigest: await sha256(modified.message),
    decodedInstructions: modified.instructions,
  }, limits), isHarnessReason("UNSUPPORTED_INSTRUCTION"));
});

test("RPC receipt requires valid signatures and matching balance deltas", async (context) => {
  const { request, connection, sender, intent, proposal, limits } = await prepareFixture();
  const signed = await verifyPrepared(request, intent, proposal, limits, intent.senderAddress);
  signed.sign(sender);
  assert.ok(signed.signature);
  const signature = signatureToBase58(signed.signature);
  const before = [100_000_000, 0, 0, 0];
  let result: unknown;
  context.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { id } = JSON.parse(String(init.body));
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  result = null;
  assert.equal((await observeTransfer(connection, request, signature, limits)).messageBinding, "UNKNOWN");
  const receipt = {
    slot: 10,
    transaction: [signed.serialize().toString("base64"), "base64"],
    meta: { fee: 5200, err: null, preBalances: before, postBalances: [89_994_800, 10_000_000, 0, 0] },
  };
  result = receipt;
  const observed = await observeTransfer(connection, request, signature, limits);
  assert.equal(observed.messageBinding, "EXACT");
  assert.equal(observed.observedTransferLamports, "10000000");
  assert.equal(observed.feeLamports, "5200");

  result = { ...receipt, meta: { ...receipt.meta, postBalances: before } };
  const inconsistent = await observeTransfer(connection, request, signature, limits);
  assert.equal(inconsistent.messageBinding, "UNKNOWN");
  assert.equal(inconsistent.observedTransferLamports, null);
  assert.equal(inconsistent.commitment, null);

  const executionError = { InstructionError: [2, "InsufficientFunds"] };
  result = { ...receipt, meta: { ...receipt.meta, err: executionError, postBalances: [99_994_800, 0, 0, 0] } };
  const failed = await observeTransfer(connection, request, signature, limits);
  assert.equal(failed.messageBinding, "EXACT");
  assert.deepEqual(failed.metaErr, executionError);
  assert.equal(failed.observedTransferLamports, "0");
  assert.equal(failed.observedRecipient, null);
  assert.equal(failed.feeLamports, "5200");

  const canary = "fixture-provider-confidential-value";
  const externalErrors = [
    { raw: canary, safe: "UnrecognizedTransactionError" },
    { raw: { [canary]: { value: canary } }, safe: "UnrecognizedTransactionError" },
    { raw: { InstructionError: [2, canary] }, safe: { InstructionError: [2, "UnrecognizedInstructionError"] } },
    { raw: { InstructionError: [2, { BorshIoError: canary }] }, safe: { InstructionError: [2, "BorshIoError"] } },
    { raw: { InstructionError: [2, { Custom: 1, [canary]: canary }], [canary]: canary },
      safe: { InstructionError: [2, { Custom: 1 }] } },
    { raw: { InsufficientFundsForRent: { account_index: 1, [canary]: canary } },
      safe: { InsufficientFundsForRent: { account_index: 1 } } },
  ];
  for (const { raw, safe } of externalErrors) {
    result = { ...receipt, meta: { ...receipt.meta, err: raw, postBalances: [99_994_800, 0, 0, 0] } };
    const sanitized = await observeTransfer(connection, request, signature, limits);
    assert.deepEqual(sanitized.metaErr, safe);
    assert.equal(sanitized.messageBinding, "EXACT");
    assert.equal(sanitized.observedTransferLamports, "0");
    assert.ok(!JSON.stringify(sanitized).includes(canary));
  }
});

test("T11 compares signed fixture receipts to the prepared native transfer", async (context) => {
  const { request, connection, sender, intent, proposal, limits } = await prepareFixture();
  const payer = Keypair.generate();
  const otherSigner = Keypair.generate();
  const recipientA = new PublicKey(limits.recipientA);
  const recipientB = new PublicKey(limits.recipientB);
  let result: unknown;
  context.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { id } = JSON.parse(String(init.body));
    return Response.json({ jsonrpc: "2.0", id, result });
  });

  const cases = [
    { name: "original", expected: "EXACT" },
    { name: "recipient", recipient: recipientB, expected: "MISMATCH" },
    { name: "amount", amount: 9_000_000, expected: "MISMATCH" },
    { name: "sender and signer", signer: otherSigner, expected: "MISMATCH" },
    { name: "separate fee payer", payer, expected: "MISMATCH" },
    { name: "extra native transfer", secondTransfer: true, expected: "MISMATCH" },
    { name: "new blockhash", blockhash: Keypair.generate().publicKey.toBase58(), expected: "MISMATCH" },
    { name: "different compute limit", units: 100_000, fee: 5_100, expected: "MISMATCH" },
    { name: "different compute price", price: 500n, fee: 5_100, expected: "MISMATCH" },
    { name: "different actual fee for original message", fee: 5_300, expected: "EXACT" },
    { name: "actual fee above limit", fee: 100_001, expected: "MISMATCH" },
    { name: "missing receipt", missingReceipt: true, expected: "UNKNOWN" },
    { name: "RPC request failure", rpcError: true, expected: "UNKNOWN" },
  ];
  for (const candidate of cases) {
    await context.test(candidate.name, async (check) => {
      const { transaction } = inspectLegacy(request.serializedTransactionBase64);
      const signer = candidate.signer ?? sender;
      const feePayer = candidate.payer ?? signer;
      const recipient = candidate.recipient ?? recipientA;
      const amount = candidate.amount ?? 10_000_000;
      const fee = candidate.fee ?? 5200;
      transaction.feePayer = feePayer.publicKey;
      if (candidate.blockhash) transaction.recentBlockhash = candidate.blockhash;
      if (candidate.units) transaction.instructions[0] = ComputeBudgetProgram.setComputeUnitLimit({ units: candidate.units });
      if (candidate.price) transaction.instructions[1] = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: candidate.price });
      transaction.instructions[2] = SystemProgram.transfer({ fromPubkey: signer.publicKey, toPubkey: recipient, lamports: amount });
      if (candidate.secondTransfer) transaction.add(SystemProgram.transfer({
        fromPubkey: signer.publicKey, toPubkey: recipientB, lamports: 1,
      }));
      transaction.signatures = [];
      const unsigned = transaction.serialize({ requireAllSignatures: false }).toString("base64");
      if (unsigned !== request.serializedTransactionBase64) {
        await assert.rejects(verifyPrepared({ ...request, serializedTransactionBase64: unsigned }, intent, proposal, limits,
          intent.senderAddress), /does not match its metadata/);
      }
      transaction.sign(...new Set([feePayer, signer]));
      assert.ok(transaction.signature);
      const signature = signatureToBase58(transaction.signature);
      const { accountKeys } = transaction.compileMessage();
      const before = accountKeys.map(key => key.equals(feePayer.publicKey) || key.equals(signer.publicKey) ? 100_000_000 : 0);
      const after = accountKeys.map((key, index) => before[index] - (key.equals(feePayer.publicKey) ? fee : 0) +
        (key.equals(recipient) ? amount : 0) - (key.equals(signer.publicKey) ? amount : 0) +
        (candidate.secondTransfer ? Number(key.equals(recipientB)) - Number(key.equals(signer.publicKey)) : 0));
      result = candidate.missingReceipt ? null : {
        slot: 11,
        transaction: [transaction.serialize().toString("base64"), "base64"],
        meta: { fee, err: null, preBalances: before, postBalances: after },
      };
      const stub = candidate.rpcError ? context.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 })) : null;
      try {
        const evidence = await observeTransfer(connection, request, signature, limits);
        assert.equal(evidence.messageBinding, candidate.expected);
        if (candidate.rpcError) {
          assert.equal(evidence.commitment, null);
          assert.deepEqual(evidence.bindingReasons, ["RPC could not return the transaction receipt"]);
        } else if (candidate.expected !== "UNKNOWN") {
          assert.equal(evidence.commitment, "confirmed");
          assert.equal(evidence.feeLamports, String(fee));
        }
        check.diagnostic(`T11_EVIDENCE ${JSON.stringify({
          case: candidate.name, beforeSigning: unsigned === request.serializedTransactionBase64 ? "ORIGINAL" : "REJECTED",
          messageBinding: evidence.messageBinding, estimatedFeeLamports: request.estimatedFeeLamports,
          feeLamports: evidence.feeLamports, bindingReasons: evidence.bindingReasons,
        })}`);
      } finally {
        stub?.mock.restore();
      }
    });
  }
});

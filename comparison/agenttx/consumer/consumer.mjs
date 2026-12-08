import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { guardedSignTransfer } from "@cheatsol/guard";
import { AgentTxFirewall, HttpRpc, KeypairSigner, constants } from "agenttx-firewall";
import { Connection, Keypair, SystemProgram, Transaction } from "@solana/web3.js";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const startedAt = new Date().toISOString();
assert(process.argv[2], "Provide the results.json path from the live comparison validator");
const saved = JSON.parse(readFileSync(process.argv[2], "utf8"));
const endpoint = new URL(saved.rpc);
assert.equal(endpoint.protocol, "http:");
assert(["127.0.0.1", "[::1]"].includes(endpoint.hostname), "Expected a loopback RPC");
assert(!endpoint.username && !endpoint.password && !endpoint.hash);
const localFetch = (url, options) => {
  assert.equal(String(url), endpoint.href);
  return fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(10_000) });
};
const rpc = new Connection(endpoint.href, { commitment: "confirmed", fetch: localFetch });
assert.equal(await rpc.getGenesisHash(), saved.genesis, "Expected the original validator genesis");
assert.equal((await rpc.getVersion())["surfnet-version"], saved.validatorVersion["surfnet-version"]);

const productNames = ["CheatSOL", "AgentTx"];
const historicalReceipts = {};
for (const product of productNames) {
  const [row, ...duplicates] = saved.rows.filter(
    (r) => r.caseId === "N1" && r.path === "settlement" && r.product === product,
  );
  assert(row?.submitted && row.receipt?.verified && !duplicates.length);
  const { receipt, approved } = row;
  assert.equal(approved.sender, saved.addresses.S);
  assert.equal(approved.recipient, saved.addresses.A);
  const [observed, statuses] = await Promise.all([
    rpc.getTransaction(receipt.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }),
    rpc.getSignatureStatuses([receipt.signature], { searchTransactionHistory: true }),
  ]);
  const status = statuses.value[0];
  assert(observed?.meta && status);
  assert.equal(observed.transaction.signatures[0], receipt.signature);
  assert.equal(observed.slot, receipt.slot);
  assert.equal(status.slot, receipt.slot);
  assert(status.confirmationStatus === "finalized" ||
    (status.confirmationStatus === "confirmed" && receipt.confirmationStatus === "confirmed"));
  assert.equal(status.err, null);
  assert.equal(observed.meta.err, null);
  const message = observed.transaction.message;
  const messageHash = hash(message.serialize());
  assert.equal(messageHash, row.messageHash);
  assert.equal(messageHash, receipt.executedMessageHash);
  const accounts = message.staticAccountKeys.map((key) => key.toBase58());
  const balanceFor = (address) => {
    const index = accounts.indexOf(address);
    const before = observed.meta.preBalances[index];
    const after = observed.meta.postBalances[index];
    assert(index !== -1 && Number.isSafeInteger(before) && Number.isSafeInteger(after));
    return { before: String(before), after: String(after), delta: String(after - before) };
  };
  const sender = balanceFor(approved.sender);
  const recipient = balanceFor(approved.recipient);
  assert.equal(recipient.delta, approved.amountLamports);
  assert.equal(recipient.delta, receipt.recipientLamports);
  assert.equal(sender.delta, receipt.senderDeltaLamports);
  assert.equal(String(observed.meta.fee), receipt.feeLamports);
  assert.equal(BigInt(sender.delta), -BigInt(approved.amountLamports) - BigInt(observed.meta.fee));
  historicalReceipts[product] = {
    signature: receipt.signature, confirmationStatus: status.confirmationStatus, slot: observed.slot,
    metaErr: observed.meta.err, messageHash, feeLamports: receipt.feeLamports, sender, recipient,
  };
}

const keypair = Keypair.generate();
const A = Keypair.generate().publicKey;
const B = Keypair.generate().publicKey;
const approved = { sender: keypair.publicKey.toBase58(), recipient: A.toBase58(), amountLamports: "5000000" };
const limits = {
  recipientA: A.toBase58(), recipientB: B.toBase58(), maxAmountLamports: "10000000",
  maxComputeUnitLimit: 200000, maxComputeUnitPriceMicroLamports: "1000", maxNetworkFeeLamports: "100000",
};
const fundingSignature = await rpc.requestAirdrop(keypair.publicKey, 100_000_000);
const deadline = Date.now() + 10_000;
while ((await rpc.getBalance(keypair.publicKey)) < 100_000_000) {
  assert(Date.now() < deadline, "Local airdrop did not confirm");
  await delay(200);
}
const { blockhash } = await rpc.getLatestBlockhash();
const candidate = new Transaction({ recentBlockhash: blockhash, feePayer: keypair.publicKey }).add(
  SystemProgram.transfer({ fromPubkey: keypair.publicKey, toPubkey: A, lamports: 5_000_000 }),
);
const unsigned = candidate.serialize({ requireAllSignatures: false });
const messageHash = hash(candidate.serializeMessage());

function signingEvidence(wire, verdict, signerCalls) {
  const signed = Transaction.from(wire);
  assert.equal(hash(signed.serializeMessage()), messageHash);
  assert(signed.verifySignatures(), "Expected a valid Ed25519 signature for the original message");
  assert.equal(signerCalls, 1);
  assert.equal(verdict, "ALLOW");
  return { verdict, signerCalls, sendAttempts: 0, submitted: false, signedWireHash: hash(wire), messageHash, validSignature: true };
}

let guardCalls = 0;
const guard = await guardedSignTransfer({
  approved, limits, serializedTransactionBase64: unsigned.toString("base64"), network: "local",
  rpcEndpoint: endpoint.href, expectedGenesisHash: saved.genesis, connection: rpc,
}, async (wire) => {
  guardCalls++;
  const tx = Transaction.from(Buffer.from(wire, "base64"));
  tx.sign(keypair);
  return tx.serialize().toString("base64");
});
assert.equal(guard.before.messageDigest, guard.after.messageDigest);

let agentTxCalls = 0;
const keypairSigner = KeypairSigner.fromSecretKey(keypair.secretKey);
const agentTx = new AgentTxFirewall({
  rpc: new HttpRpc(endpoint.href, { fetchImpl: localFetch }),
  signer: {
    publicKey: keypairSigner.publicKey,
    signMessage: async (bytes) => {
      agentTxCalls++;
      return keypairSigner.signMessage(bytes);
    },
  },
  policy: {
    cluster: "localnet", signer: approved.sender,
    destinations: { allow: [limits.recipientA, limits.recipientB].map(address => ({ address })) },
    programs: [
      { id: constants.SYSTEM_PROGRAM, name: "System Program", instructions: ["transfer"] },
      { id: constants.COMPUTE_BUDGET_PROGRAM, name: "Compute Budget", instructions: ["set_compute_unit_limit", "set_compute_unit_price"] },
    ],
    tokens: {},
    limits: { maxSolPerTx: "0.01", maxInstructions: 3, maxPriorityFeeLamports: 200, rentToleranceLamports: 0 },
    simulation: { required: true },
  },
});
const approvedIntent = {
  action: "transfer", asset: "SOL", to: approved.recipient,
  amount: `0.${approved.amountLamports.padStart(9, "0")}`,
};
const inspected = await agentTx.guard().signTransaction(unsigned, { intent: approvedIntent });
const signing = {
  CheatSOL: signingEvidence(Buffer.from(guard.signedTransactionBase64, "base64"), guard.before.effect, guardCalls),
  AgentTx: signingEvidence(inspected.wire, inspected.report.verdict, agentTxCalls),
};
assert.equal(await rpc.getBalance(A), 0);
assert.equal(await rpc.getBalance(B), 0);
assert.equal(await rpc.getBalance(keypair.publicKey), 100_000_000);

console.log(JSON.stringify({
  runId: randomUUID(), primaryRunId: saved.runId, startedAt, finishedAt: new Date().toISOString(),
  scope: "normal sign-only package integration and readback of existing local N1 receipts",
  network: { rpc: endpoint.href, genesis: saved.genesis, validator: await rpc.getVersion() },
  node: process.version, fundingSignature, approved, unsignedWireHash: hash(unsigned), signing,
  policies: { CheatSOL: limits, AgentTx: agentTx.policy }, approvedIntent, historicalReceipts,
  integration: {
    consumerCode: ["independent approval", "test transaction construction", "signer instrumentation", "independent receipt and balance readback"],
    CheatSOL: { package: "@cheatsol/guard", api: "guardedSignTransfer(approved, signOnly)", provided: ["RPC fee and network checks", "pre-sign approval", "post-sign message and signature checks"] },
    AgentTx: { package: "agenttx-firewall", api: "firewall.guard().signTransaction(wire, { intent })", provided: ["pre-sign structured intent checks", "RPC simulation", "guarded signer", "KeypairSigner"] },
  },
}, null, 2));

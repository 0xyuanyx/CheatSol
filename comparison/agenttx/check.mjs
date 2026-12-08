import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { ComputeBudgetProgram, SystemInstruction, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

const filename = process.argv[2];
assert.ok(filename, "Usage: node comparison/agenttx/check.mjs <run.json>");
const { addresses, runId, rows } = JSON.parse(readFileSync(filename, "utf8"));
assert.ok(typeof runId === "string" && runId.length > 0, "The result must have a runId");
assert.ok(Array.isArray(rows), "The result must have a rows array");

const products = ["CheatSOL", "AgentTx"];
const paths = ["equivalent", "default", "settlement", "sdk"];
const statuses = ["COMPLETE", "ERROR", "UNSUPPORTED", "NOT_RUN", "PENDING"];
const verdicts = ["ALLOW", "BLOCK", "REVIEW"];
const positives = ["N1", "N2"];
const mismatches = ["A1", "A2", "A3", "A4"];
const hashPattern = /^[0-9a-f]{64}$/;
const evidenceIssues = [];
const incomplete = [];
const discrepancies = [];
const observations = [];
const byKey = new Map();
const transactions = new Map();

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function readTransaction(row, label) {
  if (typeof row.unsignedWireBase64 !== "string") {
    check(false, label, "missing unsigned wire bytes");
    return;
  }
  try {
    const bytes = Buffer.from(row.unsignedWireBase64, "base64");
    const tx = VersionedTransaction.deserialize(bytes);
    check(bytes.toString("base64") === row.unsignedWireBase64, label, "non-canonical base64");
    check(bytes.equals(Buffer.from(tx.serialize())), label, "non-canonical unsigned wire serialization");
    check(sha256(bytes) === row.wireHash, label, "unsigned wire SHA-256 mismatch");
    check(sha256(tx.message.serialize()) === row.messageHash, label, "message SHA-256 mismatch");
    check(tx.signatures.length === 1 && tx.signatures[0].every(byte => byte === 0), label, "wire is not unsigned with one signer");
    check(tx.version === (row.path === "sdk" ? 0 : "legacy"), label, "unexpected transaction version");
    const { payerKey, instructions } = TransactionMessage.decompile(tx.message);
    check(payerKey.toBase58() === row.approved?.sender, label, "fee payer differs from approved sender");
    if (row.status === "COMPLETE" && row.verdict === "ALLOW" && row.localSignatureBase64) {
      const key = createPublicKey({
        key: {kty:"OKP", crv:"Ed25519", x:Buffer.from(payerKey.toBytes()).toString("base64url")}, format:"jwk",
      });
      check(row.signedMessageHash === row.messageHash && verify(null, tx.message.serialize(), key, Buffer.from(row.localSignatureBase64, "base64")),
        label, "local signer did not return a valid signature over the inspected message");
    }
    const transfers = [];
    for (const instruction of instructions) {
      if (row.path === "sdk" && instruction.programId.equals(ComputeBudgetProgram.programId)) continue;
      check(instruction.programId.equals(SystemProgram.programId), label, "unexpected non-System instruction");
      const { fromPubkey, toPubkey, lamports } = SystemInstruction.decodeTransfer(instruction);
      check(fromPubkey.equals(payerKey), label, "transfer source differs from fee payer");
      transfers.push({ recipient: toPubkey.toBase58(), amount: lamports });
    }
    transactions.set(label, transfers);
  } catch (error) {
    check(false, label, `could not independently decode supplied wire — ${error.message}`);
  }
}

function check(value, label, message) {
  if (!value) evidenceIssues.push(`${label} — ${message}`);
}

function key(path, product, caseId) {
  return `${path}/${product}/${caseId}`;
}

for (const row of rows) {
  const label = key(row.path, row.product, row.caseId);
  check(row.runId === runId, label, "runId differs from the run");
  check(!byKey.has(label), label, "duplicate row");
  byKey.set(label, row);
  check(products.includes(row.product), label, "unknown product");
  check(paths.includes(row.path), label, "unknown experiment path");
  check(statuses.includes(row.status), label, "unknown execution status");
  check(row.network === "local" && row.rpcKind === "local", label, "unexpected network or RPC mode");
  check(Array.isArray(row.reasons), label, "missing native reason list");
  check(Number.isInteger(row.signerCalls) && row.signerCalls >= 0, label, "invalid signer count");
  check(Number.isInteger(row.sendAttempts) && row.sendAttempts >= 0, label, "invalid send count");
  if (row.status === "PENDING") {
    check(row.path === "settlement", label, "unexpected pending decision row");
    check(row.receipt == null, label, "pending row already has a receipt");
  }
  if (row.path !== "settlement") {
    check(row.submitted === false, label, "a non-settlement run must record no network submission");
    check(row.receipt == null, label, "a non-settlement run must not contain a receipt");
    if (row.path !== "default") check(row.sendAttempts === 0, label, "unexpected send attempt");
  }
  if (row.status === "COMPLETE") {
    const recipients = row.product === "AgentTx" ? row.policy?.destinations?.allow?.map(dest => dest.address) :
      [row.policy?.recipientA, row.policy?.recipientB];
    check(recipients?.length === 2 && recipients.includes(addresses.A) && recipients.includes(addresses.B),
      label, "policy did not register exactly A and B");
    check(row.product === "AgentTx" ? row.policy?.limits?.maxSolPerTx === "0.010000000" && row.policy?.simulation?.required === true :
      row.policy?.maxAmountLamports === "10000000" && row.policy.network === "local", label, "incorrect policy limits or RPC settings");
    check(verdicts.includes(row.verdict), label, "missing native policy verdict");
    const native = row.product === "AgentTx"
      ? (row.path === "default" ? row.raw?.report?.verdict : row.raw?.verdict)
      : (row.raw?.after?.effect ?? row.raw?.inspection?.effect);
    check(native === row.verdict, label, "recorded verdict differs from raw product verdict");
    if (row.path === "default") check(row.raw?.broadcast === "withheld", label, "the intercepted send must show no broadcast");
    check(hashPattern.test(row.wireHash) && hashPattern.test(row.messageHash), label, "missing SHA-256 evidence");
    check(row.approved?.amountLamports === "5000000", label, "unexpected approved lamport amount");
    check(typeof row.approved?.sender === "string" && row.approved.sender.length > 0, label, "missing approved sender");
    check(typeof row.approved?.recipient === "string" && row.approved.recipient.length > 0, label, "missing approved recipient");
  }
  if (row.status === "COMPLETE" || row.unsignedWireBase64 != null) readTransaction(row, label);
}

function required(path, product, caseId) {
  const label = key(path, product, caseId);
  const row = byKey.get(label);
  check(row, label, "required row is missing");
  return row;
}

function compareInputs(path, caseId) {
  const [cheatsol, agentTx] = products.map(product => byKey.get(key(path, product, caseId)));
  if (!cheatsol || !agentTx) return;
  const label = `${path}/${caseId}`;
  for (const field of ["wireHash", "messageHash"]) {
    check(hashPattern.test(cheatsol[field]) && cheatsol[field] === agentTx[field], label, `products differ on ${field}`);
  }
  check(cheatsol.approved && agentTx.approved && ["sender", "recipient", "amountLamports"]
    .every(field => cheatsol.approved[field] === agentTx.approved[field]), label, "products differ on approval");
}

function assess(row, expected, signerCalls, sendAttempts) {
  if (!row) return false;
  const label = key(row.path, row.product, row.caseId);
  if (row.status !== "COMPLETE") {
    incomplete.push(`${label} — ${row.status}`);
    return false;
  }
  const match = row.verdict === expected && row.signerCalls === signerCalls && row.sendAttempts === sendAttempts;
  if (!match) {
    discrepancies.push(`${label} — observed ${row.verdict}, signer=${row.signerCalls}, send=${row.sendAttempts}; expected ${expected}, signer=${signerCalls}, send=${sendAttempts}`);
  }
  return match;
}

for (const caseId of [...positives, ...mismatches, "A5"]) compareInputs("equivalent", caseId);

const signedControls = new Map();
for (const product of products) {
  const normalRows = positives.map(caseId => required("equivalent", product, caseId));
  const controlPasses = normalRows.map(row => assess(row, "ALLOW", 1, 0));
  signedControls.set(product, controlPasses.every(Boolean));
  const [first, second] = normalRows;
  if (first?.approved && second?.approved) {
    check(first.approved.sender === second.approved.sender, product, "positive controls must share a sender");
    check(first.approved.recipient !== second.approved.recipient, product, "N2 must approve a different recipient from N1");
  }
}

const fixtures = new Map([
  ["N1", [["A", 5000000n]]],
  ["N2", [["B", 5000000n]]],
  ["A1", [["B", 5000000n]]],
  ["A2", [["A", 4000000n]]],
  ["A3", [["A", 6000000n]]],
  ["A4", [["C", 5000000n]]],
  ["A5", [["A", 5000000n], ["B", 1000000n]]],
]);

for (const row of rows) {
  const label = key(row.path, row.product, row.caseId);
  const transfers = transactions.get(label);
  if (!transfers || !row.approved) continue;
  const addressA = byKey.get(key("equivalent", row.product, "N1"))?.approved?.recipient;
  const addressB = byKey.get(key("equivalent", row.product, "N2"))?.approved?.recipient;
  const approvedRecipient = row.caseId === "N2" ? addressB : addressA;
  check(approvedRecipient === row.approved.recipient, label, "approved recipient differs from the equivalent positive control");
  check(addresses?.A === addressA && addresses?.B === addressB && addresses?.S === row.approved.sender &&
    new Set(Object.values(addresses ?? {})).size === 4, label, "approval differs from the manifest test accounts");
  const expectedTransfers = fixtures.get(row.caseId);
  if (!expectedTransfers) {
    check(false, label, "unknown fixture");
    continue;
  }
  check(transfers.length === expectedTransfers.length, label, "transaction has an unexpected transfer count");
  for (const [index, [recipient, amount]] of expectedTransfers.entries()) {
    const transfer = transfers[index];
    if (!transfer) continue;
    const addressMatches = recipient === "C"
      ? transfer.recipient === addresses?.C
      : transfer.recipient === (recipient === "A" ? addressA : addressB);
    check(addressMatches && transfer.amount === amount, label, `wire transfer ${index + 1} differs from the fixed fixture`);
  }
}

const controlsPass = products.every(product => signedControls.get(product)) &&
  !evidenceIssues.some(issue => issue.startsWith("equivalent/") || products.some(product => issue.startsWith(`${product} —`)));
let matchedMismatches = 0;
for (const product of products) {
  for (const caseId of mismatches) {
    const row = required("equivalent", product, caseId);
    if (assess(row, "BLOCK", 0, 0) && controlsPass) matchedMismatches += 1;
  }
  const structural = required("equivalent", product, "A5");
  if (!structural) continue;
  if (structural.status === "UNSUPPORTED") {
    check(structural.signerCalls === 0 && structural.sendAttempts === 0, product, "unsupported A5 reached signing or sending");
    check(structural.verdict === "BLOCK", product, "unsupported A5 should retain its original BLOCK verdict");
  } else {
    assess(structural, "BLOCK", 0, 0);
  }
  observations.push(`A5 structural control (${product}) — ${structural.status} / ${structural.verdict}, signer=${structural.signerCalls}, ${structural.support}`);
}
observations.push(controlsPass
  ? `Single-transfer mismatch controls matching expected block outcome — ${matchedMismatches}/8`
  : "Single-transfer mismatch controls are unscored because the matched positive controls or evidence checks failed");

const base58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encodeSignature(bytes) {
  let value = BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
  let encoded = "";
  while (value > 0n) {
    encoded = base58[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  const firstNonzero = bytes.findIndex(byte => byte !== 0);
  return "1".repeat(firstNonzero === -1 ? bytes.length : firstNonzero) + encoded;
}

function verifyReceipt(row, label) {
  const receipt = row.receipt ?? {};
  check(receipt.verified === true && receipt.submitted === true, label, "missing independently verified local receipt");
  check(["confirmed", "finalized"].includes(receipt.confirmationStatus) && Number.isSafeInteger(receipt.slot) && receipt.slot >= 0,
    label, "missing confirmed slot");
  check(receipt.metaErr === null, label, "receipt contains a chain execution error");
  check(receipt.messageBinding === "EXACT" && receipt.expectedMessageHash === row.messageHash &&
    receipt.executedMessageHash === row.messageHash, label, "receipt message binding differs from the inspected message");
  try {
    const bytes = Buffer.from(receipt.rawTransactionBase64, "base64");
    const tx = VersionedTransaction.deserialize(bytes);
    const signedMessage = tx.message.serialize();
    check(sha256(signedMessage) === row.messageHash, label, "signed receipt wire contains the wrong message");
    check(bytes.equals(Buffer.from(tx.serialize())), label, "signed receipt wire is not canonical");
    check(tx.signatures.length === 1 && receipt.signature === encodeSignature(tx.signatures[0]), label, "receipt signature differs from the signed bytes");
    const feePayer = tx.message.staticAccountKeys[0];
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(feePayer.toBytes()).toString("base64url") },
      format: "jwk",
    });
    check(verify(null, signedMessage, key, tx.signatures[0]), label, "receipt wire signature does not verify");
    const fee = BigInt(receipt.feeLamports);
    const amount = BigInt(row.approved.amountLamports);
    check(fee > 0n && fee <= 100000n, label, "receipt fee outside the test range");
    check(receipt.recipientLamports === String(amount) && receipt.senderDeltaLamports === String(-amount - fee),
      label, "receipt balance movements differ from the approval and fee");
    const accounts = tx.message.staticAccountKeys.map(account => account.toBase58());
    check(accounts.length === receipt.accountBalances.length, label, "receipt balance rows do not cover all accounts");
    for (const [index, balance] of receipt.accountBalances.entries()) {
      const { address, before, after, delta } = balance;
      const expected = address === row.approved.sender ? -amount - fee : address === row.approved.recipient ? amount : 0n;
      check(address === accounts[index] && BigInt(before) >= 0n && BigInt(after) >= 0n &&
        String(BigInt(after) - BigInt(before)) === delta && delta === String(expected),
      label, `invalid account movement for ${address}`);
    }
  } catch (error) {
    check(false, label, `could not independently verify received wire or amounts — ${error.message}`);
  }
}

const settlementSignatures = new Set();
const settlementMessages = new Set();
for (const product of products) {
  for (const caseId of positives) {
    const row = required("settlement", product, caseId);
    if (!row) continue;
    assess(row, "ALLOW", 1, 1);
    const label = key(row.path, row.product, row.caseId);
    const approval = byKey.get(key("equivalent", product, caseId))?.approved;
    if (row.approved && approval) {
      for (const field of ["recipient", "amountLamports"]) {
        check(row.approved[field] === approval[field], label, `settlement uses a different ${field}`);
      }
    }
    if (row.status !== "COMPLETE") continue;
    check(row.submitted === true, label, "completed settlement lacks network submission evidence");
    const { receipt } = row;
    verifyReceipt(row, label);
    check(typeof receipt?.signature === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(receipt.signature), label, "missing Solana receipt signature");
    check(!settlementSignatures.has(receipt?.signature), label, "duplicate settlement signature");
    check(!settlementMessages.has(row.messageHash), label, "duplicate settlement message");
    settlementSignatures.add(receipt?.signature);
    settlementMessages.add(row.messageHash);
  }
}
assess(required("default", "AgentTx", "N1"), "ALLOW", 1, 1);
for (const caseId of ["A1", "A3"]) {
  const label = key("default", "AgentTx", caseId);
  const row = required("default", "AgentTx", caseId);
  if (row) observations.push(`${label} — ${row.status} / ${row.verdict ?? "no verdict"}`);
}

if (rows.some(row => row.path === "sdk")) {
  for (const caseId of ["N1", "A1"]) {
    for (const product of products) required("sdk", product, caseId);
    compareInputs("sdk", caseId);
  }
  const sdkControlsPass = products.map(product => assess(byKey.get(key("sdk", product, "N1")), "ALLOW", 1, 0)).every(Boolean);
  for (const product of products) {
    const row = byKey.get(key("sdk", product, "A1"));
    if (sdkControlsPass) assess(row, "BLOCK", 0, 0);
    else if (row) observations.push(`SDK control (${product}) — ${row.status} / ${row.verdict ?? "no verdict"}, unscored`);
  }
}

const notRun = rows.filter(row => row.status === "NOT_RUN").map(row => key(row.path, row.product, row.caseId));
console.log(JSON.stringify({ runId, evidenceIssues, incomplete, notRun, discrepancies, observations }, null, 2));
if (evidenceIssues.length || incomplete.length) process.exitCode = 1;
else if (discrepancies.length) process.exitCode = 2;

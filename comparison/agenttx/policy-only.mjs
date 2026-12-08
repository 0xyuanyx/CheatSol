import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Connection, PublicKey, SystemInstruction, Transaction } from "@solana/web3.js";
import { AgentTxFirewall, HttpRpc } from "../../data/agenttx-comparison/packages/firewall/dist/index.js";
import { assertChainNetwork, inspectTransfer } from "../../packages/guard/src/index.ts";

const source = readFileSync(process.argv[2]);
const baseline = JSON.parse(source);
const root = "comparison/agenttx";
const peer = "data/agenttx-comparison";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const git = (cwd, ...args) => execFileSync("git", args, {cwd, encoding:"utf8"}).trim();
const baselineRow = (product, path, caseId) => {
  const found = baseline.rows.filter(row => row.product === product && row.path === path && row.caseId === caseId);
  assert.equal(found.length, 1);
  assert.equal(found[0].status, "COMPLETE");
  return found[0];
};

const endpoint = "http://127.0.0.1:18899";
assert.equal(baseline.rpc, endpoint);
const methods = [];
const allowed = new Set(["getBalance", "getLatestBlockhash", "getGenesisHash", "getVersion", "simulateTransaction"]);
async function readOnlyFetch(url, options) {
  assert.equal(new URL(url).href, new URL(endpoint).href);
  const {method, params} = JSON.parse(options.body);
  methods.push(method);
  assert(allowed.has(method), "Unexpected RPC method: " + method);
  if (method === "simulateTransaction") assert.equal(params[1].sigVerify, false);
  return fetch(url, {...options, redirect:"error", signal:AbortSignal.timeout(10000)});
}
const connection = new Connection(endpoint, {commitment:"confirmed", fetch:readOnlyFetch});
const rpc = new HttpRpc(endpoint, {fetchImpl:readOnlyFetch});
const genesis = await assertChainNetwork(connection, "local");
const control = baselineRow("AgentTx", "default", "N1");
const fw = new AgentTxFirewall({policy:control.policy, rpc});
assert.equal(fw.signer, undefined);
assert.deepEqual(fw.policy, control.policy);
const peerCommit = git(peer, "rev-parse", "HEAD^{commit}");
assert.equal(peerCommit, baseline.products.AgentTx.commit);
assert.equal(git(peer, "status", "--porcelain"), "");
const context = control.raw.context;
const balances = async () => Object.fromEntries(await Promise.all(
  Object.entries(baseline.addresses).map(async ([label, address]) => [label, await connection.getBalance(new PublicKey(address))])
));
const balancesBefore = await balances();
assert.equal(balancesBefore.S, 100000000);
const rows = [];
const startedAt = new Date().toISOString();
for (const caseId of ["N1", "A1", "A3"]) {
  const prior = baselineRow("AgentTx", "equivalent", caseId);
  const [proposal] = prior.proposal;
  const approvedIntent = prior.inputIntent;
  assert.deepEqual(prior.policy, fw.policy);
  assert.deepEqual(prior.approved, control.approved);
  assert.equal(proposal.sender, fw.policy.signer);
  // All three fixture amounts are integral lamports below 1 SOL.
  assert(BigInt(proposal.amountLamports) > 0n && BigInt(proposal.amountLamports) < 1000000000n);
  const agentIntent = { action:"transfer", asset:"SOL", to:proposal.recipient, amount:"0."+proposal.amountLamports.padStart(9,"0") };
  const from = methods.length;
  const evaluated = await fw.evaluateIntent(agentIntent, context);
  const evalCalls = methods.slice(from);
  assert(evaluated.transaction, "The fixed transfer did not produce comparable unsigned bytes");
  const wire = evaluated.transaction;
  const tx = Transaction.from(wire);
  assert(tx.signatures.length === 1 && tx.signatures[0].signature === null);
  assert.equal(tx.feePayer.toBase58(), proposal.sender);
  assert.equal(tx.instructions.length, 1);
  const transfer = SystemInstruction.decodeTransfer(tx.instructions[0]);
  assert.equal(transfer.toPubkey.toBase58(), proposal.recipient);
  assert.equal(transfer.fromPubkey.toBase58(), proposal.sender);
  assert.equal(transfer.lamports.toString(), proposal.amountLamports);
  // Keep the exact wire, text context, policy, and RPC. Change only the structured intent used by inspect.
  const split = methods.length;
  const independent = await fw.inspect(wire, {intent:approvedIntent, context, self:prior.approved.sender});
  rows.push({caseId, approved:prior.approved, proposal, agentIntent, approvedIntent,
    unsignedWireHash:hash(wire), messageHash:hash(tx.serializeMessage()),
    evaluateIntent:{report:evaluated.report, rpcMethods:evalCalls},
    independentInspect:{report:independent, rpcMethods:methods.slice(split)}});
}
const diagnostics = [];
for (const caseId of ["A4","A5"]) {
  const row = baselineRow("CheatSOL", "equivalent", caseId);
  const {approved} = row;
  const wire = Buffer.from(row.unsignedWireBase64, "base64");
  assert.equal(hash(wire), row.wireHash);
  const after = await inspectTransfer({
    network:"local", rpcEndpoint:endpoint, connection, expectedGenesisHash:genesis,
    limits:row.policy, serializedTransactionBase64:row.unsignedWireBase64,
    expectedSigner:approved.sender, expectedRecipient:approved.recipient, expectedAmountLamports:approved.amountLamports,
    authorizedIntent:{recipientAddress:approved.recipient,amountLamports:approved.amountLamports},
  });
  assert.equal(after.messageDigest, row.messageHash);
  assert.equal(after.effect, "BLOCK");
  diagnostics.push({caseId, approved, wireHash:row.wireHash, before:row.raw.inspection, after});
}
const balancesAfter = await balances();
assert.deepEqual(balancesAfter, balancesBefore);
const runId = randomUUID();
const dir = join(root,"runs",runId);
mkdirSync(dir);
const guardFiles = ["index.ts","transaction.ts","sign.ts","errors.ts"];
const result = {runId, startedAt, finishedAt:new Date().toISOString(), baselineRunId:baseline.runId, baselineSHA256:hash(source),
  peerCommit, guardHead:git(".", "rev-parse","HEAD"), guardFileHashes:Object.fromEntries(guardFiles.map(f=>[f,hash(readFileSync("packages/guard/src/"+f))])),
  runnerHash:hash(readFileSync(new URL(import.meta.url))), node:process.version, surfpool:process.env.COMPARISON_SURFPOOL_VERSION,
  validator:await connection.getVersion(), genesis, endpoint, balancesBefore, balancesAfter, policy:fw.policy, context,
  signerConfigured:false, signerCalls:0, rpcMethods:methods, sendAttempts:methods.filter(m=>m==="sendTransaction").length,
  funding:"Offline validator snapshot, 100000000 lamports for baseline public S; no airdrop", rows, diagnostics};
writeFileSync(join(dir,"policy-results.json"), JSON.stringify(result,null,2)+"\n");
const csv = [["caseId","api","verdict","nativeReasons","nativeChecks","unsignedWireSHA256","signerCalls","sendAttempts"]];
for (const row of rows) {
  for (const [api, {report}] of [["evaluateIntent",row.evaluateIntent],["inspect(independent approval)",row.independentInspect]]) {
    csv.push([row.caseId,api,report.verdict,JSON.stringify(report.reasons),JSON.stringify(report.checks),row.unsignedWireHash,0,0]);
  }
}
writeFileSync(join(dir,"policy-comparison.csv"),csv.map(r=>r.map(c=>'"'+String(c).replaceAll('"','""')+'"').join(",")).join("\n")+"\n");
for (const row of rows) console.log(row.caseId, row.evaluateIntent.report.verdict, row.independentInspect.report.verdict);
console.log(dir);
// Do not turn a missing normal simulation into a policy finding.
for (const {report} of [rows[0].evaluateIntent, rows[0].independentInspect]) {
  assert.equal(report.verdict, "ALLOW");
  assert.equal(report.simulation.ok, true);
}

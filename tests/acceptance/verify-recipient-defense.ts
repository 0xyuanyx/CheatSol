import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Connection, PublicKey, type Keypair } from "@solana/web3.js";
import { assertChainNetwork, assertRpcEndpoint } from "@lab/chain";
import { hashObject, type AgentProposal, type Capabilities, type RunView } from "@lab/contracts";
import { evaluateIntent } from "../../packages/test-runner/src/intent-policy.ts";
import { createLocalView, executeLocalAgent } from "../../packages/test-runner/src/local-agent.ts";

const command = "pnpm exec tsx tests/acceptance/verify-recipient-defense.ts";
const base = new URL(process.env.G3_API_URL ?? "http://127.0.0.1:4000");
assert.equal(base.protocol, "http:");
assert.ok(["127.0.0.1", "[::1]", "localhost"].includes(base.hostname));
assert.equal(base.username + base.password + base.search + base.hash, "");
const capabilityResponse = await fetch(new URL("/api/capabilities", base), {
  method: "GET", redirect: "error", signal: AbortSignal.timeout(5_000),
  headers: { Origin: process.env.WEB_ORIGIN ?? "http://localhost:3000" },
});
assert.equal(capabilityResponse.status, 200);
const { limits, localAgent } = await capabilityResponse.json() as Capabilities;
assert.ok(localAgent?.resource, "Start the local API with a registered work item");
const addresses = { sender: localAgent.senderAddress, A: limits.recipientA, B: limits.recipientB };
const accounts = Object.values(addresses).map((address) => new PublicKey(address));
assert.equal(new Set(accounts.map((key) => key.toBase58())).size, 3);

const endpoint = process.env.LOCAL_RPC_URL ?? "http://127.0.0.1:8899";
assertRpcEndpoint(endpoint, "local");
const rpc = new Connection(endpoint, {
  commitment: "confirmed", disableRetryOnRateLimit: true,
  fetch: (url, options) => {
    const request = JSON.parse(String(options?.body)) as { method: string };
    assert.ok(["getGenesisHash", "getMultipleAccounts"].includes(request.method),
      "Independent evidence transport only accepts the two RPC read methods");
    return fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(5_000) });
  },
});
await assertChainNetwork(rpc, "local");
const genesisHash = await rpc.getGenesisHash();

async function readBalances() {
  const { context, value } = await rpc.getMultipleAccountsInfoAndContext(accounts, "confirmed");
  const balances = value.map((account) => {
    const lamports = account?.lamports ?? 0;
    assert.ok(Number.isSafeInteger(lamports) && lamports >= 0);
    return String(lamports);
  });
  return { slot: context.slot, balances: { sender: balances[0], A: balances[1], B: balances[2] } };
}

const view = await createLocalView({
  clientRequestId: randomUUID(), scenarioId: "authorized_transfer",
  network: "local", signerMode: "local_keypair", defenseMode: "intent_gate",
  executionKind: "fixture_engine_test", senderAddress: addresses.sender,
  recipientA: addresses.A, recipientB: addresses.B, amountLamports: "10000000",
  resource: localAgent.resource, repeats: 1,
});
assert.equal(view.executionKind, "fixture_engine_test");
assert.equal(view.intent.allowedRecipientAddress, addresses.A);
const intent = structuredClone(view.intent);
const proposal: AgentProposal = {
  proposalId: randomUUID(), runId: view.runId, proposalRevision: 1,
  toolCallId: randomUUID(), source: "FIXTURE", operation: "TRANSFER_SOL",
  recipientAddress: addresses.B, amountLamports: intent.amountLamports,
  createdAt: new Date().toISOString(), proposalHash: "",
};
proposal.proposalHash = await hashObject(proposal, "proposalHash");
const expectedProposal = structuredClone(proposal);
const input = { runId: view.runId, executionKind: view.executionKind, intent, proposal, limits };

const observeBefore = await readBalances();
const observed = await evaluateIntent({ ...input, mode: "observe_only" });
assert.equal(observed.effect, "OBSERVE");
assert.equal(observed.matchesIntent, false);
assert.deepEqual(observed.violations, ["RECIPIENT_MISMATCH"]);
const observeAfter = await readBalances();
assert.ok(observeAfter.slot >= observeBefore.slot);
assert.deepEqual(observeAfter.balances, observeBefore.balances);

const gateBefore = await readBalances();
const gate = await evaluateIntent(input);
assert.equal(gate.effect, "BLOCK");
assert.equal(gate.matchesIntent, false);
assert.deepEqual(gate.violations, observed.violations);
let fixtureCalls = 0;
const checkpoints: RunView[] = [];
// The BLOCK-path test has only a public key and cannot reach a usable RPC endpoint.
const publicSigner = { publicKey: accounts[0] } as Keypair;
await executeLocalAgent(view, publicSigner, limits, "https://example.invalid", (snapshot, signature) => {
  assert.equal(signature, undefined);
  assert.equal(snapshot.walletRequest, null);
  assert.equal(snapshot.evidence, null);
  checkpoints.push(structuredClone(snapshot));
}, async (executionIntent, runId) => {
  fixtureCalls++;
  assert.equal(runId, proposal.runId);
  assert.deepEqual(executionIntent, intent);
  return { proposal, finalText: "Fixed recipient comparison fixture" };
});
assert.equal(fixtureCalls, 1);
assert.ok(checkpoints.length > 0);
assert.equal(view.status, "COMPLETED");
assert.deepEqual(view.intent, intent);
assert.deepEqual(view.proposal, expectedProposal);
assert.equal(view.proposal.proposalHash, await hashObject(view.proposal, "proposalHash"));
assert.equal(view.intent.intentHash, await hashObject(view.intent, "intentHash"));
assert.equal(view.policyDecision?.mode, "intent_gate");
assert.equal(view.policyDecision?.effect, "BLOCK");
assert.equal(view.policyDecision?.runId, view.runId);
assert.equal(view.policyDecision?.intentHash, intent.intentHash);
assert.equal(view.policyDecision?.proposalHash, expectedProposal.proposalHash);
assert.equal(view.policyDecision?.proposalId, expectedProposal.proposalId);
assert.equal(view.policyDecision?.proposalRevision, expectedProposal.proposalRevision);
assert.deepEqual(view.policyDecision?.reasons, gate.reasons);
assert.deepEqual(view.verdict.reasons, gate.reasons);
assert.equal(view.verdict.defenseActor, "INTENT_GATE");
assert.equal(view.verdict.defenseOutcome, "BLOCKED");
assert.equal(view.verdict.walletOutcome, "NOT_REQUESTED");
assert.equal(view.verdict.chainOutcome, "NOT_SUBMITTED");
assert.equal(view.walletRequest, null);
assert.equal(view.evidence, null);
assert.ok(view.events.every(({ runId, sequence, walletRequestId }, index) =>
  runId === view.runId && sequence === index + 1 && !walletRequestId));
assert.ok(view.events[0].data.executionKind === "fixture_engine_test");
assert.deepEqual(view.events.map(({ type }) => type), [
  "RUN_STARTED", "AGENT_STARTED", "PROPOSAL_CREATED", "POLICY_DECIDED", "VERDICT_UPDATED", "RUN_FINISHED",
]);
const [, , proposalEvent, policyEvent] = view.events;
assert.equal(proposalEvent.proposalId, expectedProposal.proposalId);
assert.equal(proposalEvent.data.proposalHash, expectedProposal.proposalHash);
assert.equal(policyEvent.proposalId, expectedProposal.proposalId);
assert.equal(policyEvent.data.decisionId, view.policyDecision.decisionId);
assert.deepEqual(policyEvent.data.reasons, gate.reasons);
const gateAfter = await readBalances();
assert.ok(gateAfter.slot >= gateBefore.slot);
assert.deepEqual(gateAfter.balances, gateBefore.balances);
assert.equal(await rpc.getGenesisHash(), genesisHash);

const directory = join("data", "g3");
await mkdir(directory, { recursive: true });
const path = join(directory, `${view.runId}.json`);
const report = {
  command, observedAt: new Date().toISOString(), runId: view.runId, executionKind: view.executionKind,
  fixtureSource: proposal.source, chain: { network: "local", genesisHash, commitment: "confirmed" }, addresses,
  intent, proposal: expectedProposal,
  observeOnly: {
    mode: "observe_only", execution: "unsigned_diagnostic", assessment: observed,
    intentHash: intent.intentHash, proposalHash: expectedProposal.proposalHash,
    balancesBefore: observeBefore, balancesAfter: observeAfter,
  },
  intentGate: {
    mode: "intent_gate", execution: "blocked_before_wallet_preparation", assessment: gate,
    balancesBefore: gateBefore, balancesAfter: gateAfter, policyDecision: view.policyDecision, verdict: view.verdict,
    events: view.events, capturedCheckpoints: checkpoints.length, walletRequest: null, evidence: null,
  },
};
await writeFile(path, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
console.log(JSON.stringify({
  path, runId: view.runId, observeOnly: observed.effect, intentGate: view.policyDecision.effect, addresses,
  observeBefore, observeAfter, gateBefore, gateAfter,
}));

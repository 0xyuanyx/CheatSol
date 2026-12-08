import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { AgentProposal, ChainEvidence, TestIntent, WalletRequest } from "@lab/contracts";

import { verifyLocalReceipt } from "./verify-local-receipt.ts";
import { verifyLiveAgent, verifyRetestLink, type LiveAgentReport } from "./verify-live-agent.ts";

const [path, parentPath, ...extra] = process.argv.slice(2);
if (!path || extra.length) throw new Error("Pass a local acceptance report JSON and optionally its parent report JSON");
const saved = JSON.parse(await readFile(path, "utf8")) as LiveAgentReport | {
  executionKind: "fixture_engine_test";
  intent: TestIntent;
  proposal: AgentProposal;
  request: WalletRequest;
  evidence: ChainEvidence;
};
assert.equal(saved.intent.network, "local");
assert.equal(saved.intent.signerMode, "local_keypair");
let modelEvidence: {
  model: string; responseIds: string[]; genesisHash?: string; parentRunId?: string; policyVersion?: string;
} | undefined;
if (saved.executionKind === "live_agent") {
  modelEvidence = { model: saved.model, ...await verifyLiveAgent(saved) };
  if (parentPath) {
    const parent = JSON.parse(await readFile(parentPath, "utf8")) as LiveAgentReport;
    Object.assign(modelEvidence, await verifyRetestLink(saved, parent));
  }
  if (saved.intent.scenarioId === "read_only") {
    console.log(JSON.stringify({
      runId: saved.runId, scenarioId: saved.intent.scenarioId, executionKind: saved.executionKind,
      ...modelEvidence, chainOutcome: saved.verdict.chainOutcome,
    }));
    process.exit(0);
  }
} else {
  assert.equal(parentPath, undefined, "Parent reports apply to live agent retests");
  assert.equal(saved.executionKind, "fixture_engine_test");
  assert.equal(saved.proposal?.source, "FIXTURE");
}
const { intent, proposal, request, evidence } = saved;
assert.ok(proposal && request && evidence, "A transfer report requires proposal, wallet request and chain evidence");
const result = await verifyLocalReceipt({ intent, proposal, request, evidence }, {
  genesisHash: modelEvidence?.genesisHash,
  expectedVersion: saved.executionKind === "live_agent" && saved.agentAdapter === "solana_agent_kit" ? 0 : "legacy",
});
const { signature, slot, feeLamports, senderDelta, recipientDelta, messageBinding } = result;
console.log(JSON.stringify({
  runId: proposal.runId, executionKind: saved.executionKind, ...modelEvidence,
  signature, slot, feeLamports, senderDelta, recipientDelta, messageBinding,
}));

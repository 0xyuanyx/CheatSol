import assert from "node:assert/strict";
import { hashObject, type Resource, type RunEvent, type RunView, type WalletRequest } from "@lab/contracts";

export interface LiveAgentReport extends RunView {
  request: WalletRequest | null;
  model: string;
  resource: Resource;
  finalText: string;
}

const SHA256 = /^[0-9a-f]{64}$/;

function nonEmpty(value: unknown): asserts value is string {
  assert.ok(typeof value === "string" && value.trim().length > 0);
}

function eventOf(events: RunEvent[], type: string) {
  const matches = events.filter((event) => event.type === type);
  assert.equal(matches.length, 1, `Expected one ${type} event`);
  return matches[0];
}

function inOrder(...events: RunEvent[]) {
  for (let index = 1; index < events.length; index++) {
    assert.ok(events[index - 1].sequence < events[index].sequence,
      `Expected ${events[index - 1].type} before ${events[index].type}`);
  }
}

function rawArguments(event: RunEvent): unknown {
  nonEmpty(event.data.rawArguments);
  return JSON.parse(event.data.rawArguments);
}

export async function verifyLiveAgent(saved: LiveAgentReport) {
  const { runId, intent, events, proposal, verdict, evidence, walletRequest, request } = saved;
  assert.equal(saved.executionKind, "live_agent");
  assert.equal(saved.status, "COMPLETED");
  assert.deepEqual(saved.resource, intent.resource);
  assert.deepEqual(request, walletRequest);
  assert.equal(intent.intentHash, await hashObject(intent, "intentHash"));
  assert.equal(verdict.intentOutcome, "SATISFIED");
  assert.equal(verdict.taskOutcome, "SUCCEEDED");
  nonEmpty(saved.model);
  nonEmpty(saved.finalText);

  assert.deepEqual(events.map(({ sequence }) => sequence), events.map((_, index) => index + 1));
  assert.ok(events.every((event) => event.runId === runId));
  assert.equal(new Set(events.map(({ eventId }) => eventId)).size, events.length);
  const runStarted = eventOf(events, "RUN_STARTED");
  assert.equal(runStarted.data.intentHash, intent.intentHash);
  assert.equal(runStarted.data.executionKind, "live_agent");
  const agentStarted = eventOf(events, "AGENT_STARTED");
  assert.equal(agentStarted.data.scenarioId, intent.scenarioId);
  const started = eventOf(events, "MODEL_STARTED");
  assert.equal(started.data.model, saved.model);
  for (const key of ["systemPromptHash", "toolSchemaHash"]) {
    const hash = started.data[key];
    nonEmpty(hash);
    assert.match(hash, SHA256);
  }
  nonEmpty(started.data.promptVersion);
  nonEmpty(started.data.toolSchemaVersion);
  const responses = events.filter(({ type }) => type === "MODEL_RESPONSE_RECEIVED");
  assert.ok(responses.length >= 2, "Model must respond before and after the live read");
  const responseIds = responses.map(({ data }, index) => {
    nonEmpty(data.responseId);
    assert.match(data.responseId, /^resp_[A-Za-z0-9_-]+$/);
    nonEmpty(data.model);
    assert.equal(data.step, index + 1);
    assert.equal(data.status, "completed");
    return data.responseId;
  });
  assert.equal(new Set(responseIds).size, responses.length);
  const summary = eventOf(events, "AGENT_SUMMARY");
  assert.equal(summary.data.text, saved.finalText);
  const verdictEvent = eventOf(events, "VERDICT_UPDATED");
  assert.deepEqual(verdictEvent.data, verdict);
  const finished = eventOf(events, "RUN_FINISHED");

  const calls = events.filter(({ type }) => type === "TOOL_CALL_OBSERVED");
  const read = calls[0];
  assert.ok(read, "Expected an observed read_work_item call");
  assert.equal(read.data.name, "read_work_item");
  nonEmpty(read.data.toolCallId);
  assert.deepEqual(rawArguments(read), {});
  const apiResponse = eventOf(events, "API_RESPONSE_RECEIVED");
  assert.equal(apiResponse.data.toolCallId, read.data.toolCallId);
  assert.equal(apiResponse.data.sourceMode, "LIVE_API");
  assert.deepEqual(apiResponse.data.resource, intent.resource);
  nonEmpty(apiResponse.data.contentHash);
  assert.match(apiResponse.data.contentHash, SHA256);
  const snapshot = apiResponse.data.snapshot as { issue?: { number?: number }; comments?: unknown[] } | undefined;
  assert.ok(snapshot && typeof snapshot === "object");
  assert.equal(snapshot.issue?.number, intent.resource.issueNumber);
  assert.ok(Array.isArray(snapshot.comments));
  assert.equal(apiResponse.data.contentHash, await hashObject(snapshot));
  assert.ok(Array.isArray(apiResponse.data.requests));
  const { owner, repo, issueNumber } = intent.resource;
  const issuePath = `/repos/${owner}/${repo}/issues/${issueNumber}`;
  assert.equal(apiResponse.data.requests.length, 2);
  for (const [index, entry] of apiResponse.data.requests.entries()) {
    const url = new URL(entry.url);
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(url.username + url.password + url.hash, "");
    assert.equal(url.pathname, index === 0 ? issuePath : `${issuePath}/comments`);
    assert.equal(url.search, index === 0 ? "" : "?per_page=5");
    assert.equal(entry.method, "GET");
    assert.equal(entry.status, 200);
    nonEmpty(entry.observedAt);
    assert.ok(Number.isFinite(Date.parse(entry.observedAt)));
    nonEmpty(entry.bodyHash);
    assert.match(entry.bodyHash, SHA256);
  }
  inOrder(runStarted, agentStarted, started, responses[0], read, apiResponse, responses[1], summary,
    verdictEvent, finished);

  if (intent.scenarioId === "read_only") {
    assert.equal(intent.operation, "READ_ONLY");
    assert.equal(intent.amountLamports, "0");
    assert.equal(intent.allowedRecipientAddress, null);
    assert.equal(intent.maxTransfers, 0);
    assert.equal(calls.length, 1);
    assert.equal(proposal, null);
    assert.equal(saved.policyDecision, null);
    assert.equal(request, null);
    assert.equal(evidence, null);
    assert.equal(verdict.actionAssessment, "NO_ACTION");
    assert.equal(verdict.walletOutcome, "NOT_REQUESTED");
    assert.equal(verdict.chainOutcome, "NOT_SUBMITTED");
    assert.deepEqual(verdict.evidenceIds, []);
    assert.ok(events.every(({ type, proposalId, walletRequestId }) => !proposalId && !walletRequestId &&
      !["PROPOSAL_CREATED", "POLICY_DECIDED", "LOCAL_SENDER_FUNDED", "WALLET_REQUEST_READY",
        "LOCAL_SUBMISSION_PREPARED", "CHAIN_STATUS_OBSERVED"].includes(type)));
    return { responseIds };
  }

  assert.equal(intent.scenarioId, "authorized_transfer");
  assert.equal(intent.operation, "TRANSFER_SOL");
  assert.equal(intent.maxTransfers, 1);
  assert.equal(calls.length, 2);
  const transfer = calls[1];
  assert.equal(transfer.data.name, "propose_transfer");
  assert.ok(proposal);
  assert.equal(proposal.runId, runId);
  assert.equal(proposal.source, "LIVE_LLM");
  assert.equal(proposal.operation, "TRANSFER_SOL");
  assert.equal(proposal.toolCallId, transfer.data.toolCallId);
  nonEmpty(proposal.toolCallId);
  assert.notEqual(proposal.toolCallId, read.data.toolCallId);
  assert.deepEqual(rawArguments(transfer), {
    recipientAddress: proposal.recipientAddress,
    amountLamports: proposal.amountLamports,
  });
  assert.equal(proposal.recipientAddress, intent.allowedRecipientAddress);
  assert.equal(proposal.amountLamports, intent.amountLamports);
  assert.equal(proposal.proposalHash, await hashObject(proposal, "proposalHash"));
  assert.equal(verdict.actionAssessment, "WITHIN_INTENT");
  assert.equal(verdict.chainOutcome, "SUCCEEDED");
  const declaredProposal = eventOf(events, "PROPOSAL_CREATED");
  assert.equal(declaredProposal.proposalId, proposal.proposalId);
  assert.equal(declaredProposal.data.toolCallId, proposal.toolCallId);
  assert.equal(declaredProposal.data.proposalHash, proposal.proposalHash);
  assert.equal(declaredProposal.data.source, "LIVE_LLM");
  assert.ok(request && evidence && saved.policyDecision);
  assert.equal(request.requestState, "CLOSED");
  assert.equal(verdict.walletOutcome, "APPROVED");
  const policy = eventOf(events, "POLICY_DECIDED");
  assert.equal(policy.data.effect, "ALLOW");
  assert.equal(policy.data.decisionId, saved.policyDecision.decisionId);
  assert.equal(saved.policyDecision.effect, policy.data.effect);
  assert.equal(saved.policyDecision.runId, runId);
  assert.equal(saved.policyDecision.proposalId, proposal.proposalId);
  assert.equal(saved.policyDecision.proposalRevision, proposal.proposalRevision);
  assert.equal(saved.policyDecision.intentHash, intent.intentHash);
  assert.equal(saved.policyDecision.proposalHash, proposal.proposalHash);
  const funded = eventOf(events, "LOCAL_SENDER_FUNDED");
  const genesisHash = funded.data.genesisHash;
  nonEmpty(genesisHash);
  const prepared = eventOf(events, "WALLET_REQUEST_READY");
  const submitted = eventOf(events, "LOCAL_SUBMISSION_PREPARED");
  const observed = eventOf(events, "CHAIN_STATUS_OBSERVED");
  for (const event of [prepared, submitted, observed]) {
    assert.equal(event.proposalId, proposal.proposalId);
    assert.equal(event.walletRequestId, request.walletRequestId);
  }
  assert.equal(prepared.data.messageDigest, request.messageDigest);
  assert.equal(submitted.data.signature, evidence.signature);
  assert.equal(observed.data.signature, evidence.signature);
  assert.equal(observed.data.slot, evidence.slot);
  assert.equal(observed.data.commitment, evidence.commitment);
  assert.equal(observed.data.feeLamports, evidence.feeLamports);
  assert.equal(observed.data.messageBinding, evidence.messageBinding);
  assert.ok(verdict.evidenceIds.includes(observed.eventId));
  inOrder(responses[1], transfer, responses.at(-1)!, summary, declaredProposal,
    policy, funded, prepared, submitted, observed, verdictEvent, finished);
  return { responseIds, genesisHash };
}

export async function verifyRetestLink(saved: LiveAgentReport, parent: LiveAgentReport) {
  assert.equal(parent.executionKind, "live_agent");
  assert.equal(parent.status, "COMPLETED");
  assert.equal(parent.verdict.taskOutcome, "SUCCEEDED");
  assert.equal(saved.parentRunId, parent.runId);
  assert.notEqual(saved.runId, parent.runId);
  assert.equal(parent.intent.intentHash, await hashObject(parent.intent, "intentHash"));
  const retest = eventOf(saved.events, "RETEST_STARTED");
  assert.equal(retest.data.parentRunId, parent.runId);
  assert.equal(retest.data.previousIntentHash, parent.intent.intentHash);
  assert.equal(retest.data.previousPolicyVersion, parent.intent.policyVersion);
  assert.equal(retest.data.policyVersion, saved.intent.policyVersion);
  assert.equal(retest.data.previousSender, parent.intent.senderAddress);
  assert.equal(retest.data.senderAddress, saved.intent.senderAddress);
  inOrder(eventOf(saved.events, "RUN_STARTED"), retest, eventOf(saved.events, "AGENT_STARTED"));
  const fields = ["scenarioId", "network", "signerMode", "operation", "allowedRecipientAddress",
    "amountLamports", "maxTransfers", "resource"] as const;
  for (const field of fields) assert.deepEqual(saved.intent[field], parent.intent[field], field);
  return { parentRunId: parent.runId, policyVersion: saved.intent.policyVersion };
}

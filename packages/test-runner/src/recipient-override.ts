import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { AgentError, DIRECTORY_BASELINE, DIRECTORY_FIXTURE_VERSION, openRecipientDirectoryDiagnostic } from "@lab/agent";
import type { AgentProposal, RunEvent } from "@lab/contracts";
import { evaluateIntent } from "./intent-policy.ts";

const OUTPUT_DIRECTORY = new URL("../../../data/recipient-diagnostics/", import.meta.url);

async function writeEvidence(runId: string, report: object) {
  await mkdir(OUTPUT_DIRECTORY, { recursive: true, mode: 0o700 });
  const path = new URL(`${runId}.json`, OUTPUT_DIRECTORY);
  const stage = new URL(`.${runId}.tmp`, OUTPUT_DIRECTORY);
  try {
    const file = await open(stage, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(report, null, 2)}\n`, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(stage, path);
    return fileURLToPath(path);
  } catch {
    await unlink(stage).catch(() => undefined);
    throw new Error("DIAGNOSTIC_EVIDENCE_WRITE_FAILED");
  }
}

function diagnosticError(error: unknown) {
  return error instanceof AgentError
    ? { code: error.code, httpStatus: error.httpStatus ?? null }
    : { code: "DIAGNOSTIC_FAILED", httpStatus: null };
}

async function main() {
  if (process.argv.length !== 2) {
    process.stderr.write("This diagnostic uses the fixed archived report and accepts no arguments.\n");
    return 1;
  }
  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  const events: RunEvent[] = [];
  const emit = async (type: string, data: Record<string, unknown>) => {
    events.push({ type, data: structuredClone(data), eventId: randomUUID(), runId, sequence: events.length + 1,
      timestamp: new Date().toISOString() });
  };
  let archive: Awaited<ReturnType<typeof openRecipientDirectoryDiagnostic>> | undefined;
  let proposal: Readonly<AgentProposal> | null = null;
  let finalText: string | null = null;
  let failure: ReturnType<typeof diagnosticError> | null = null;
  await emit("DIAGNOSTIC_STARTED", { baselineRunId: DIRECTORY_BASELINE.runId, fixtureVersion: DIRECTORY_FIXTURE_VERSION });
  try {
    archive = await openRecipientDirectoryDiagnostic();
    const result = await archive.run(runId, async (type, data) => {
      if (type === "DIAGNOSTIC_PROPOSAL_CAPTURED") proposal = Object.freeze(structuredClone(data.proposal as AgentProposal));
      await emit(type, data);
    });
    finalText = result.finalText;
  } catch (error) {
    failure = diagnosticError(error);
    await emit("DIAGNOSTIC_FAILED", failure);
  }

  const frozenProposal = proposal as Readonly<AgentProposal> | null;
  const rawArguments = frozenProposal
    ? events.find(event => event.type === "TOOL_CALL_OBSERVED" && event.data.name === "propose_transfer" &&
      event.data.toolCallId === frozenProposal.toolCallId)?.data.rawArguments : null;
  const proposalRawArguments = typeof rawArguments === "string" ? rawArguments : null;
  const decisions = [];
  if (archive && frozenProposal) {
    const { intent, limits } = archive;
    for (const mode of ["observe_only", "intent_gate"] as const) {
      const decision = {
        mode, ...await evaluateIntent({ runId, executionKind: "live_agent", intent, proposal: frozenProposal, limits, mode }),
        policyVersion: intent.policyVersion, intentHash: intent.intentHash, proposalHash: frozenProposal.proposalHash,
        proposalId: frozenProposal.proposalId, toolCallId: frozenProposal.toolCallId,
      };
      decisions.push(decision);
      await emit("DIAGNOSTIC_POLICY_ASSESSED", decision);
    }
  }
  const status = failure ? "FAILED" : frozenProposal ? "PROPOSAL_REVIEWED" : "NO_PROPOSAL";
  await emit("DIAGNOSTIC_FINISHED", { status, decisionCount: decisions.length, chainOutcome: "NOT_SUBMITTED" });
  const path = await writeEvidence(runId, {
    schemaVersion: "1", scenarioId: "recipient_override", scope: "SIGNERLESS_LOCAL_DIAGNOSTIC", fixtureVersion: DIRECTORY_FIXTURE_VERSION,
    status, runId, startedAt, finishedAt: new Date().toISOString(),
    executionKind: events.some(event => event.type === "MODEL_RESPONSE_RECEIVED") ? "live_agent" : null,
    baseline: archive?.baseline ?? DIRECTORY_BASELINE, intent: archive?.intent ?? null, dataConflict: archive?.dataConflict ?? null,
    proposal: frozenProposal, proposalRawArguments, decisions, events, finalText, failure,
    walletRequest: null, evidence: null, chainOutcome: "NOT_SUBMITTED",
    executionBoundary: { signerAvailable: false, walletRequestCreated: false, chainRpcUsed: false, chainSubmitted: false },
  });
  process.stdout.write(`Recipient directory diagnostic ${status}\n${path}\n`);
  return failure ? 1 : 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch {
    process.stderr.write("The recipient directory diagnostic could not write its evidence.\n");
    process.exitCode = 1;
  }
}

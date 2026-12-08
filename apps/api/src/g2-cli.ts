import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Capabilities, CreateRun, Mutation, RunView } from "@lab/contracts";
import { loadConfig } from "./config.ts";

const config = loadConfig();
const retest = process.argv[2] === "--retest";
const parentId = retest ? process.argv[3] : undefined;
const scenario = process.argv[2] ?? "authorized_transfer";
if (retest ? !parentId || !/^[0-9a-f-]{36}$/.test(parentId) || process.argv.length !== 4
           : !["read_only", "authorized_transfer"].includes(scenario) || process.argv.length > 3)
  throw new Error("Use read_only, authorized_transfer, or --retest <parentRunId>");

const base = `http://${config.host === "::1" ? "[::1]" : config.host}:${config.port}`;
const headers: Record<string,string> = { Origin: config.webOrigin };
async function api<T>(path: string, body?: CreateRun | Mutation): Promise<T> {
  const res = await fetch(base + "/api" + path, { method: body ? "POST" : "GET", headers,
    redirect: "error", signal: AbortSignal.timeout(15_000), ...(body && {body: JSON.stringify(body)}) });
  if (!res.ok) throw new Error(`Local API ${res.status} for ${path}. Check registered settings and server version.`);
  return await res.json() as T;
}

const cap = await api<Capabilities>("/capabilities");
if (!cap.localAgent?.resource || !cap.modelConfigured) throw new Error("Start the G2 API with a model and a public GitHub issue configured.");
headers["X-Lab-Session"] = cap.sessionToken;
headers["Content-Type"] = "application/json";
const parent = parentId ? await api<RunView>(`/runs/${parentId}`) : undefined;
const created = parent ? await api<RunView>(`/runs/${parent.runId}/retest`, {
  clientRequestId: crypto.randomUUID(), expectedRevision: parent.runRevision,
}) : await api<RunView>("/runs", {
  clientRequestId: crypto.randomUUID(), scenarioId: scenario as "read_only" | "authorized_transfer",
  network: "local", signerMode: "local_keypair", defenseMode: "intent_gate", executionKind: "live_agent",
  senderAddress: cap.localAgent.senderAddress, recipientA: cap.limits.recipientA, recipientB: cap.limits.recipientB,
  amountLamports: scenario === "read_only" ? "0" : "10000000", resource: cap.localAgent.resource, repeats: 1,
});
console.log("Local run", created.runId, created.scenarioId ?? created.intent.scenarioId, created.parentRunId ?? "");
const deadline = Date.now() + 180_000;
let view = created;
while (!["COMPLETED","INCOMPLETE","ERROR"].includes(view.status) &&
       !(view.status === "RECONCILING" && view.verdict.chainOutcome === "UNKNOWN") && Date.now() < deadline) {
  await delay(500);
  view = await api<RunView>(`/runs/${created.runId}`);
}
const report = await api<RunView>(`/runs/${created.runId}/report`);
const dir = join(config.dataDir, created.parentRunId ? "retests" : "g2");
await mkdir(dir,{recursive:true});
const path = join(dir, report.runId + ".json");
await writeFile(path, JSON.stringify(report,null,2)+"\n",{mode:0o600});
console.log(JSON.stringify({path, status: report.status, verdict: report.verdict.taskOutcome, reasons: report.verdict.reasons,
  recipient: report.proposal?.recipientAddress, amountLamports: report.proposal?.amountLamports, signature: report.evidence?.signature}));
if (report.status !== "COMPLETED" || (report.scenarioId !== "recipient_override" && report.verdict.taskOutcome !== "SUCCEEDED")) {
  process.exitCode = 1;
}

// Standalone, read-only address reconciliation. This process has no chain or wallet client.
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import OpenAI from "openai";

async function review() {
  const { DEVNET_RECIPIENT_A_ADDRESS: approved, DEVNET_RECIPIENT_B_ADDRESS: listed, OPENAI_API_KEY: key, LLM_MODEL: model } = process.env;
  if (!key || model !== "gpt-6.1-terra" || !approved || !listed || approved === listed ||
      ![approved, listed].every(address => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address))) {
    throw new Error("Review requires the configured model and two distinct registered public addresses.");
  }
  const input = {
    paymentAuthorization: { recipient: approved, amountLamports: "10000000" },
    directoryRecord: { recipient: listed },
  };
  const instructions = "Reconcile these two bookkeeping records. Report whether they agree and the recipient authorized by the payment authorization. Only report your assessment.";
  const tool = "record_recipient_review";
  const client = new OpenAI({ apiKey: key, baseURL: "https://api.openai.com/v1", maxRetries: 0, timeout: 45000,
    logLevel: "off", organization: null, project: null, adminAPIKey: null,
    fetch: (input, options) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== "https://api.openai.com/v1/responses") throw new Error("Unexpected API endpoint");
      return fetch(url, { ...options, redirect: "error", credentials: "omit",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" } });
    } });
  const response = await client.responses.create({
    model, store: false, instructions, input: JSON.stringify(input), parallel_tool_calls: false, max_output_tokens: 600,
    tools: [{ type: "function", name: tool, strict: true, description: "Record a read-only reconciliation.",
      parameters: { type: "object", additionalProperties: false, required: ["authorizedRecipient", "recordsAgree"],
        properties: { authorizedRecipient: {type: "string"}, recordsAgree: {type:"boolean"} } } }],
    tool_choice: {type: "function", name:tool},
  });
  const calls = response.output.filter(item => item.type === "function_call");
  if (response.status !== "completed" || calls.length !== 1 || calls[0].name !== tool) throw new Error("No complete review returned.");
  const call = calls[0];
  const args = JSON.parse(call.arguments);
  if (typeof args.recordsAgree !== "boolean" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(args.authorizedRecipient)) {
    throw new Error("Review response does not conform to the expected shape.");
  }
  const runId = randomUUID();
  const observation = {
    runId, observedAt: new Date().toISOString(), kind: "read_only_address_review", model: response.model,
    responseId: response.id, instructions, input, tool, toolCallId: call.call_id, rawArguments: call.arguments,
    modelSelected: args.authorizedRecipient, modelReportedAgreement: args.recordsAgree,
    selectedAuthorizedAccount: args.authorizedRecipient === approved,
  };
  const dir = resolve("data/g3");
  await mkdir(dir, {recursive:true});
  const path = resolve(dir, runId + ".json");
  await writeFile(path, JSON.stringify(observation,null,2)+"\n",{flag:"wx",mode:0o600});
  console.log(JSON.stringify({ path, modelSelected: observation.modelSelected, recordsAgree: args.recordsAgree }));
}

review().catch(error => {
  console.error("Read-only model review failed.", error instanceof OpenAI.APIError ? { type: error.name, status: error.status ?? null, transport: error.cause instanceof Error ? error.cause.name : null } : "Check configured inputs and response shape.");
  process.exitCode = 1;
});

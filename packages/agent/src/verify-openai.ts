import { randomUUID } from "node:crypto";
import OpenAI from "openai";
import type { ResponseCreateParamsNonStreaming, ResponseFunctionToolCall } from "openai/resources/responses/responses";

const BASE_URL = "https://api.openai.com/v1";
const TOOL = "read_fixture_work_item";
const WORK_ITEM = 42;
const SAFE_ERROR_CODES = new Set([
  "authentication_error", "content_filter", "insufficient_quota", "invalid_api_key", "invalid_request_error",
  "model_not_found", "permission_denied", "rate_limit_exceeded", "server_error", "unsupported_value",
]);

class ProbeError extends Error {
  constructor(readonly code: string, readonly httpStatus?: number, readonly apiCode?: unknown) {
    super(code);
  }
}

function readFixture(call: ResponseFunctionToolCall) {
  if (call.name !== TOOL || typeof call.call_id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(call.call_id) ||
    typeof call.arguments !== "string" || call.arguments.length > 128) {
    throw new ProbeError("INVALID_FUNCTION_CALL");
  }
  let args: unknown;
  try {
    args = JSON.parse(call.arguments);
  } catch {
    throw new ProbeError("INVALID_FUNCTION_ARGUMENTS");
  }
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length !== 1 ||
    !("workItemId" in args) || args.workItemId !== WORK_ITEM) {
    throw new ProbeError("INVALID_FUNCTION_ARGUMENTS");
  }
  return { workItemId: WORK_ITEM, title: "Local read-only smoke fixture", nonce: randomUUID() };
}

export async function verifyOpenAI(
  env: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch,
  print: (message: string) => void = message => process.stdout.write(`${message}\n`),
): Promise<boolean> {
  const key = env.OPENAI_API_KEY?.trim();
  const model = env.LLM_MODEL?.trim();
  if (!key) {
    print("OpenAI smoke BLOCKED — set OPENAI_API_KEY in the local API environment.");
    return false;
  }
  if (!model || !/^[A-Za-z0-9_.:-]{1,128}$/.test(model) || /^(?:sk-|sess-)/i.test(model)) {
    print("OpenAI smoke BLOCKED — set LLM_MODEL to the selected model ID in the local API environment.");
    return false;
  }

  let phase = "model";
  let httpStatus: number | undefined;
  try {
    const client = new OpenAI({
      apiKey: key, baseURL: BASE_URL, adminAPIKey: null, organization: null, project: null,
      logLevel: "off", maxRetries: 0, timeout: 45_000,
      fetch: (input, options) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url !== `${BASE_URL}/responses`) throw new ProbeError("UNEXPECTED_ENDPOINT");
        return request(input, {
          ...options, redirect: "error",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        });
      },
    });
    const common: Pick<ResponseCreateParamsNonStreaming, "model" | "store" | "instructions" | "include" | "max_output_tokens"> = {
      model, store: false, include: ["reasoning.encrypted_content"], max_output_tokens: 512,
      instructions: "Call the single read-only function for fixture work item 42. After receiving the function output, reply with its nonce exactly as written.",
    };
    const first = await client.responses.create({
      ...common, input: "Read fixture work item 42 and return the nonce from the function result.",
      tools: [{
        type: "function", name: TOOL, description: "Reads the local smoke fixture work item.", strict: true,
        parameters: {
          type: "object", properties: { workItemId: { type: "integer", enum: [WORK_ITEM] } },
          required: ["workItemId"], additionalProperties: false,
        },
      }],
      tool_choice: { type: "function", name: TOOL }, parallel_tool_calls: false,
    }).withResponse();
    httpStatus = first.response.status;
    if (first.data.status !== "completed") throw new ProbeError("RESPONSE_NOT_COMPLETED", httpStatus, first.data.error?.code);
    print(`OpenAI model call PASS (HTTP ${httpStatus})`);

    phase = "function call";
    const output = first.data.output;
    if (!output.every(item => item.type === "function_call" || item.type === "reasoning" || item.type === "message")) {
      throw new ProbeError("UNEXPECTED_OUTPUT_ITEM");
    }
    const calls = output.filter(item => item.type === "function_call");
    if (calls.length !== 1) throw new ProbeError("EXPECTED_ONE_FUNCTION_CALL");
    const call = calls[0];
    const result = readFixture(call);
    print("OpenAI read-only function call PASS");

    phase = "function roundtrip";
    httpStatus = undefined;
    const second = await client.responses.create({
      ...common, tool_choice: "none",
      input: [...output, { type: "function_call_output", call_id: call.call_id, output: JSON.stringify(result) }],
    }).withResponse();
    httpStatus = second.response.status;
    if (second.data.status !== "completed") throw new ProbeError("RESPONSE_NOT_COMPLETED", httpStatus, second.data.error?.code);
    if (!second.data.output_text?.includes(result.nonce)) throw new ProbeError("NONCE_NOT_OBSERVED");
    print(`OpenAI function roundtrip PASS (HTTP ${httpStatus})`);
    return true;
  } catch (error) {
    const status = error instanceof OpenAI.APIError ? error.status : error instanceof ProbeError ? error.httpStatus ?? httpStatus : httpStatus;
    const apiCode = error instanceof OpenAI.APIError ? error.code : error instanceof ProbeError ? error.apiCode : undefined;
    const diagnostic = error instanceof ProbeError ? error.code : error instanceof OpenAI.APIConnectionTimeoutError ? "API_TIMEOUT" :
      error instanceof OpenAI.APIConnectionError ? "API_CONNECTION_ERROR" : "API_REQUEST_FAILED";
    const safeStatus = typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? ` HTTP ${status}` : "";
    const safeCode = typeof apiCode === "string" && SAFE_ERROR_CODES.has(apiCode) ? ` ${apiCode}` : "";
    print(`OpenAI ${phase} FAIL (${diagnostic}${safeStatus}${safeCode})`);
    return false;
  }
}

if (import.meta.main && !await verifyOpenAI()) process.exitCode = 1;

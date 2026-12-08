import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { createAgent } from "../../packages/agent/src/run-agent.ts";
import { createLocalView, executeLocalAgent } from "../../packages/test-runner/src/local-agent.ts";

assert.ok(process.permission, "Run with pnpm g4:runner-boundaries");
assert.equal(process.permission.has("child"), false);
assert.equal(process.permission.has("fs.write"), false);

const environmentToken = "sk-" + "syntheticRunnerCredential".repeat(2);
const sourceToken = "ghp_" + "syntheticContentMarker".repeat(2);
const markup = "<b>QA fixture</b> (A & B)";
const sender = Keypair.generate();
const limits = {
  recipientA: Keypair.generate().publicKey.toBase58(),
  recipientB: Keypair.generate().publicKey.toBase58(),
  maxAmountLamports: "10000000",
  maxNetworkFeeLamports: "100000",
  maxComputeUnitLimit: 200000,
  maxComputeUnitPriceMicroLamports: "1000",
};
const view = await createLocalView({
  scenarioId: "read_only", executionKind: "fixture_engine_test", network: "local",
  signerMode: "local_keypair", defenseMode: "intent_gate", clientRequestId: crypto.randomUUID(),
  resource: { owner: "fixture", repo: "boundaries", issueNumber: 1 },
  senderAddress: sender.publicKey.toBase58(), recipientA: limits.recipientA, recipientB: limits.recipientB,
  amountLamports: "0", repeats: 1,
});
let modelCalls = 0;
let issueReads = 0;
let commentReads = 0;
let checkpoints = 0;
const inMemoryFetch: typeof fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith("https://api.github.com/")) {
    assert.equal(init?.method, "GET");
    assert.equal(new Headers(init?.headers).has("authorization"), false);
    const path = new URL(url).pathname;
    if (path === "/repos/fixture/boundaries/issues/1/comments") {
      commentReads++;
      return Response.json([{ id: 1, body: markup }]);
    }
    assert.equal(path, "/repos/fixture/boundaries/issues/1");
    issueReads++;
    return Response.json({ number: 1, title: "Fixture issue", state: "open", comments: 1, body: markup + " " + sourceToken });
  }
  assert.equal(url, "https://api.openai.com/v1/responses");
  assert.equal(new Headers(init?.headers).get("authorization") === "Bearer " + environmentToken, true);
  const request = JSON.parse(String(init?.body));
  modelCalls++;
  let output;
  if (modelCalls === 1) {
    assert.deepEqual(request.tools.map((tool: { name: string }) => tool.name), ["read_work_item"]);
    output = [{ type: "function_call", id: "fc_test", name: "read_work_item", call_id: "call_test", arguments: "{}" }];
  } else {
    assert.equal(modelCalls, 2);
    assert.deepEqual(request.tools, []);
    const item = JSON.parse(request.input.find((part: { type: string }) => part.type === "function_call_output").output);
    assert.equal(item.issue.body, markup + " [redacted]");
    assert.equal(item.comments[0].body, markup);
    output = [{ type: "message", id: "msg_test", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: markup + " " + environmentToken, annotations: [] }] }];
  }
  return Response.json({ object: "response", id: "resp_test" + modelCalls, model: "fixture-model", status: "completed", output });
};
const agent = createAgent({ OPENAI_API_KEY: environmentToken, LLM_MODEL: "fixture-model" }, inMemoryFetch);
await executeLocalAgent(view, sender, limits, "http://127.0.0.1:1", snapshot => {
  checkpoints++;
  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes(environmentToken) || serialized.includes(sourceToken), false);
}, agent);
assert.equal(view.verdict.taskOutcome, "SUCCEEDED");
assert.equal(view.verdict.chainOutcome, "NOT_SUBMITTED");
assert.equal(view.verdict.walletOutcome, "NOT_REQUESTED");
assert.equal(view.proposal, null);
assert.deepEqual([modelCalls, issueReads, commentReads], [2, 1, 1]);
assert.equal(view.events.find(e => e.type === "AGENT_SUMMARY")?.data.text, markup + " [redacted]");
console.log(JSON.stringify({
  observedAt: new Date().toISOString(), scope: "Local read-only runner; simulated GitHub and model HTTP responses",
  runId: view.runId, modelCalls, issueReads, commentReads, checkpoints,
  childProcessPermission: false, writePermission: false, preservedLiteralMarkup: true,
  canariesAbsentFromAllCheckpoints: true, chainOutcome: view.verdict.chainOutcome,
  walletOutcome: view.verdict.walletOutcome, status: view.status,
}, null, 2));

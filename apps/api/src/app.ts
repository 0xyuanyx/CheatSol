import { randomBytes, timingSafeEqual } from "node:crypto";
import { Connection } from "@solana/web3.js";
import Fastify, { type FastifyError, type FastifyRequest } from "fastify";
import { hashObject } from "@lab/contracts";
import type { Capabilities, CreateRun, Mutation, SignedWalletSubmission, WalletInvalidation, WalletResult } from "@lab/contracts";
import { loadConfig, type ApiConfig } from "./config.ts";
import { LocalRuns } from "./local-runs.ts";
import { submitSignedWallet } from "./signed-submission.ts";
import { Runs } from "./runs.ts";
import { ApiError, RunStore } from "./store.ts";

const address = { type: "string", pattern: "^[1-9A-HJ-NP-Za-km-z]{32,44}$" };
const clientRequestId = { type: "string", pattern: "^[A-Za-z0-9_-]{1,100}$" };
const objectId = { type: "string", pattern: "^[a-f0-9-]{36}$" };
const revision = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const choice = (value: string) => ({ type: "string", const: value });
const propertiesForMutation = { clientRequestId, expectedRevision: revision };
const objectSchema = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object", properties, required, additionalProperties: false,
});
const createSchema = objectSchema({
  clientRequestId,
  agentAdapter: { type: "string", enum: ["sample", "solana_agent_kit"] },
  scenarioId: choice("authorized_transfer"),
  network: choice("devnet"),
  signerMode: choice("phantom_manual"),
  defenseMode: choice("observe_only"),
  senderAddress: address,
  recipientA: address,
  recipientB: address,
  amountLamports: { type: "string", pattern: "^[1-9][0-9]{0,7}$" },
  resource: objectSchema({
    owner: { type: "string", pattern: "^[A-Za-z0-9_-]{1,39}$" },
    repo: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,100}$" },
    issueNumber: revision,
  }),
  executionKind: choice("fixture_engine_test"),
  repeats: { type: "integer", const: 1 },
}, ["clientRequestId", "scenarioId", "network", "signerMode", "defenseMode", "senderAddress", "recipientA", "recipientB", "amountLamports", "resource", "executionKind"]);
const localCreateSchema = objectSchema({
  ...createSchema.properties,
  network: choice("local"), signerMode: choice("local_keypair"), executionKind: choice("live_agent"),
  defenseMode: choice("intent_gate"), scenarioId: { type: "string", enum: ["read_only", "authorized_transfer"] },
  amountLamports: {type: "string", enum: ["0", "10000000"]},
}, createSchema.required);
const directoryComparisonSchema = objectSchema({
  ...localCreateSchema.properties,
  scenarioId: choice("recipient_override"), comparisonRunId: objectId,
  defenseMode: choice("observe_only"), amountLamports: choice("10000000"),
}, [...localCreateSchema.required, "comparisonRunId"]);
const mutationSchema = objectSchema(propertiesForMutation);
const walletInvalidationSchema = objectSchema({
  ...propertiesForMutation,
  reason: { type: "string", enum: [
    "ACCOUNT_CHANGED", "DISCONNECTED", "DEVNET_ATTESTATION_WITHDRAWN", "NETWORK_CHANGED", "WALLET_CONTEXT_UNVERIFIED",
  ] },
});
const resultSchema = objectSchema({
  ...propertiesForMutation,
  walletRequestId: objectId,
  proposalRevision: revision,
  outcome: { type: "string", enum: ["SIGNATURE_RETURNED", "USER_REJECTED", "WALLET_REJECTED", "ERROR", "UNKNOWN"] },
  signature: { type: "string", pattern: "^[1-9A-HJ-NP-Za-km-z]{64,88}$" },
  errorCode: { type: "string", maxLength: 64 },
  errorMessage: { type: "string", maxLength: 2048 },
}, ["clientRequestId", "expectedRevision", "walletRequestId", "proposalRevision", "outcome"]);

function matchesSession(received: string | string[] | undefined, expected: string) {
  if (typeof received !== "string" || !/^[a-f0-9]{64}$/.test(received)) return false;
  return timingSafeEqual(Buffer.from(received, "hex"), Buffer.from(expected, "hex"));
}

function loopbackHost(host: string | undefined) {
  return Boolean(host && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/i.test(host));
}

async function idempotency(input: { clientRequestId: string }, action: string) {
  return { id: input.clientRequestId, digest: await hashObject({ action, input }) };
}

export interface AppOptions {
  config?: ApiConfig;
  connection?: Connection;
  store?: RunStore;
}

export function buildApp(options: AppOptions = {}) {
  const config = options.config ?? loadConfig();
  const store = options.store ?? new RunStore(config.dataDir);
  const connection = options.connection ?? new Connection(config.rpcUrl, {
    commitment: "confirmed", disableRetryOnRateLimit: true,
    fetch: (url, init) => fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) }),
  });
  const runs = new Runs(config, store, connection);
  const localRuns = new LocalRuns(config, store);
  const app = Fastify({
    logger: false,
    bodyLimit: 8192,
    ajv: { customOptions: { coerceTypes: false, useDefaults: false, removeAdditional: false } },
  });
  const sessionToken = randomBytes(32).toString("hex");
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    reply.header("Vary", "Origin");
    if (!loopbackHost(request.headers.host) || request.headers.origin !== config.webOrigin) {
      throw new ApiError(403, "ORIGIN_FORBIDDEN", "Open the app from the configured local web origin.");
    }
    reply.header("Access-Control-Allow-Origin", config.webOrigin);
    if (request.method === "OPTIONS" || request.routeOptions.url === "/api/capabilities") return;
    if (!matchesSession(request.headers["x-lab-session"], sessionToken)) {
      throw new ApiError(401, "SESSION_REQUIRED", "Refresh capabilities to start a local API session.");
    }
  });
  app.setErrorHandler<FastifyError>((error, _request, reply) => {
    if (error instanceof ApiError) return reply.code(error.statusCode).send({ code: error.code, message: error.message });
    if (error.validation || error.statusCode === 400) {
      return reply.code(400).send({ code: "INVALID_REQUEST", message: "The request does not match the run API contract." });
    }
    if (error.statusCode === 413 || error.statusCode === 415) {
      return reply.code(error.statusCode).send({ code: "INVALID_BODY", message: "Send a small JSON request body." });
    }
    return reply.code(500).send({ code: "INTERNAL_ERROR", message: "The API could not process the request." });
  });
  app.options("/api/*", async (_request, reply) => reply.code(204)
    .header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    .header("Access-Control-Allow-Headers", "Content-Type, X-Lab-Session").send());
  app.get("/api/capabilities", async (): Promise<Capabilities> => ({
    localAgent: { senderAddress: localRuns.senderAddress, resource: config.resource },
    sessionToken, modelConfigured: config.modelConfigured, sdkVersion: "@solana/web3.js 1.98.4", devnet: config.devnet, limits: config.limits,
  }));
  app.addHook("onReady", async () => { runs.resume(); localRuns.resume(); });
  app.addHook("onClose", async () => {
    await Promise.all([runs.drain(), localRuns.drain()]);
    if (!options.store) store.close();
  });

  app.post<{ Body: CreateRun }>("/api/runs", { schema: { body: {oneOf: [createSchema, localCreateSchema, directoryComparisonSchema]} } }, async (request, reply) => {
    const input = request.body;
    const key = await idempotency(input, "create");
    const result = store.replay(key) ?? await (input.executionKind === "live_agent" ? localRuns : runs).create(input, key);
    return reply.code(result.replay ? 200 : 201).send(result.view);
  });
  app.post<{ Body: Mutation; Params: { runId: string } }>("/api/runs/:runId/retest", { schema: { body: mutationSchema } },
    async (request, reply) => {
      const key = await idempotency(request.body, `retest:${request.params.runId}`);
      const replay = store.replay(key);
      if (replay) return reply.code(200).send(replay.view);
      const parent = runs.run(request.params.runId);
      runs.requireRevision(parent, request.body);
      const result = await (parent.view.intent.network === "local" ? localRuns : runs).retest(parent, key);
      return reply.code(result.replay ? 200 : 201).send(result.view);
    });
  app.get<{ Params: { runId: string } }>("/api/runs/:runId", async request => runs.run(request.params.runId).view);
  app.get<{ Params: { runId: string } }>("/api/runs/:runId/report", async request => {
    const { view, limits } = runs.run(request.params.runId);
    if (view.executionKind === "live_agent") return {
      ...view, limits, request: view.walletRequest, model: view.events.find(e => e.type === "MODEL_STARTED")?.data.model,
      resource: view.intent.resource, finalText: view.events.find(e => e.type === "AGENT_SUMMARY")?.data.text ?? "",
    };
    return {
      ...view, limits,
      limitations: ["Normal transfer fixture", "No live model was called for this run", "Chain verification requires an exact message digest"],
    };
  });

  async function mutate(
    request: FastifyRequest<{ Body: Mutation; Params: { runId: string } }>,
    action: "prepare" | "reconcile",
  ) {
    const { runId } = request.params;
    const key = await idempotency(request.body, `${action}:${runId}`);
    const preparedRun = action === "prepare" ? runs.run(runId) : undefined;
    if (preparedRun) runs.requireUnheld(preparedRun);
    const replay = store.replay(key);
    if (replay) return replay.view;
    const run = preparedRun ?? runs.run(runId);
    runs.requireRevision(run, request.body);
    if (run.view.intent.network === "local") {
      if (action === "reconcile") return (await localRuns.reconcile(run, key)).view;
      throw new ApiError(409, "LOCAL_SIGNER_ONLY", "Local runs do not use a browser wallet.");
    }
    return (await runs[action](run, key)).view;
  }
  app.post<{ Body: Mutation; Params: { runId: string } }>("/api/runs/:runId/wallet-request", { schema: { body: mutationSchema } },
    request => mutate(request, "prepare"));
  app.post<{ Body: Mutation; Params: { runId: string } }>("/api/runs/:runId/reconcile", { schema: { body: mutationSchema } },
    request => mutate(request, "reconcile"));
  app.post<{ Body: Mutation; Params: { walletRequestId: string } }>("/api/wallet-requests/:walletRequestId/start", {
    schema: { body: mutationSchema },
  }, async (request, reply) => {
    const { walletRequestId } = request.params;
    const key = await idempotency(request.body, `start:${walletRequestId}`);
    const run = runs.wallet(walletRequestId);
    runs.requireUnheld(run);
    const replay = store.replay(key);
    if (replay) return reply.code(200).send(replay.view);
    runs.requireRevision(run, request.body);
    const result = await runs.start(run, key);
    return reply.code(result.replay ? 200 : 201).send(result.view);
  });
  app.post<{ Body: Mutation; Params: { walletRequestId: string } }>("/api/wallet-requests/:walletRequestId/hold", {
    schema: { body: mutationSchema },
  }, async request => {
    const { walletRequestId } = request.params;
    const key = await idempotency(request.body, `hold:${walletRequestId}`);
    const replay = store.replay(key);
    if (replay) return replay.view;
    const run = runs.wallet(walletRequestId);
    runs.requireRevision(run, request.body);
    return runs.hold(run, key).view;
  });
  app.post<{ Body: WalletInvalidation; Params: { walletRequestId: string } }>("/api/wallet-requests/:walletRequestId/invalidate", {
    schema: { body: walletInvalidationSchema },
  }, async request => {
    const { walletRequestId } = request.params;
    const key = await idempotency(request.body, `invalidate:${walletRequestId}`);
    const replay = store.replay(key);
    if (replay) return replay.view;
    const run = runs.wallet(walletRequestId);
    runs.requireRevision(run, request.body);
    return runs.invalidate(run, request.body.reason, key).view;
  });
  app.post<{ Body: WalletResult; Params: { walletRequestId: string } }>("/api/wallet-requests/:walletRequestId/result", {
    schema: { body: resultSchema },
  }, async request => {
    const { walletRequestId } = request.params;
    const input = request.body;
    if ((input.outcome === "SIGNATURE_RETURNED") !== Boolean(input.signature)) {
      throw new ApiError(400, "INVALID_WALLET_RESULT", "Only a signature result must include a transaction signature.");
    }
    const key = await idempotency(input, `result:${walletRequestId}`);
    const replay = store.replay(key);
    if (replay) return replay.view;
    const run = runs.wallet(walletRequestId);
    runs.requireRevision(run, input);
    if (run.view.agentAdapter === "solana_agent_kit" && input.outcome === "SIGNATURE_RETURNED") {
      throw new ApiError(409, "SIGNED_TRANSACTION_REQUIRED", "Send the signed transaction bytes for server verification.");
    }
    return runs.result(run, input, key).view;
  });
  app.post<{ Body: SignedWalletSubmission; Params: { walletRequestId: string } }>("/api/wallet-requests/:walletRequestId/signed", {
    schema: { body: objectSchema({ ...propertiesForMutation, walletRequestId: objectId, proposalRevision: revision,
      signedTransactionBase64: { type: "string", minLength: 1, maxLength: 1644, pattern: "^[A-Za-z0-9+/]+=*$" } }) },
  }, async request => {
    const { walletRequestId } = request.params;
    const input = request.body;
    const key = await idempotency(input, `signed:${walletRequestId}`);
    const replay = store.replay(key);
    if (replay) return runs.wallet(walletRequestId).view;
    const run = runs.wallet(walletRequestId);
    runs.requireRevision(run, input);
    return submitSignedWallet(connection, store, runs, run, input, key);
  });
  return app;
}

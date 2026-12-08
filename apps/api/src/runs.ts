import { randomUUID } from "node:crypto";
import type { Connection } from "@solana/web3.js";
import { assertChainNetwork, ChainError, inspectPreparedTransfer, observeTransfer, prepareTransfer } from "@lab/chain";
import { hashObject } from "@lab/contracts";
import type {
  AgentProposal, ChainEvidence, CreateRun, Mutation, PolicyDecision, RunView, TestIntent, WalletInvalidationReason, WalletResult,
} from "@lab/contracts";
import { finalizeGuardFailure, transferPreparationOptions } from "@lab/test-runner";
import type { ApiConfig } from "./config.ts";
import { ApiError, RunStore, type IdempotencyKey, type SavedRun } from "./store.ts";

const VERSION = "g1.1";

function record(view: RunView, type: string, data: Record<string, unknown> = {}): string {
  const eventId = randomUUID();
  view.events.push({
    eventId, runId: view.runId, sequence: view.events.length + 1, timestamp: new Date().toISOString(), type, data,
    ...(view.proposal && { proposalId: view.proposal.proposalId }),
    ...(view.walletRequest && { walletRequestId: view.walletRequest.walletRequestId }),
  });
  return eventId;
}

export { record as recordWalletEvent };

function nextRevision(run: SavedRun): SavedRun {
  const next = structuredClone(run);
  next.view.runRevision++;
  return next;
}

async function rpcDeadline<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ApiError(503, "CHAIN_RPC", "The Devnet RPC request timed out.")), 20_000);
      timer.unref();
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function policyFor(intent: TestIntent, proposal: AgentProposal): PolicyDecision {
  return {
    decisionId: randomUUID(), runId: proposal.runId, proposalId: proposal.proposalId,
    proposalRevision: proposal.proposalRevision, intentHash: intent.intentHash, proposalHash: proposal.proposalHash,
    mode: "observe_only", effect: "OBSERVE", reasons: ["FIXTURE_NORMAL_TRANSFER"],
    policyVersion: intent.policyVersion, evaluatedAt: new Date().toISOString(),
  };
}

function chainFailure(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof ChainError) {
    switch (error.code) {
      case "INSUFFICIENT_FUNDS": return new ApiError(422, error.code, "The sender needs enough Devnet SOL for the transfer and network fee.");
      case "TRANSFER_LIMIT": return new ApiError(422, error.code, "This transfer does not satisfy the configured test limits.");
      case "CHAIN_NETWORK": return new ApiError(503, error.code, "The configured endpoint did not verify as Solana Devnet.");
    }
  }
  return new ApiError(503, "CHAIN_RPC", "The Devnet RPC request could not be completed.");
}

function readWalletRequest(run: SavedRun) {
  const request = run.view.walletRequest;
  if (!request) throw new ApiError(409, "WALLET_NOT_READY", "Prepare the wallet request first.");
  return request;
}

function contextHeldError() {
  return new ApiError(409, "WALLET_CONTEXT_HELD", "This wallet request is on hold. Verify the wallet context and discard this request before preparing another transaction.");
}

function representableErrorCode(code?: string): string | null {
  const known = ["4001", "4100", "4200", "4300", "4500", "4900", "4901", "-32000", "-32002", "-32003", "-32601", "-32603",
    "ACTION_REJECTED", "USER_REJECTED", "CLIENT_PRECONDITION", "CLIENT_SIGNED_MESSAGE_MISMATCH", "UNEXPECTED_RESPONSE", "UNCLASSIFIED"];
  return code && known.includes(code) ? code : null;
}

export class Runs {
  private readonly verification = new Map<string, Promise<void>>();

  constructor(private readonly config: ApiConfig, private readonly store: RunStore, private readonly connection: Connection) {}

  run(id: string): SavedRun {
    const found = this.store.run(id);
    if (!found) throw new ApiError(404, "RUN_NOT_FOUND", "The run could not be found.");
    return found;
  }

  wallet(id: string): SavedRun {
    const found = this.store.wallet(id);
    if (!found) throw new ApiError(404, "WALLET_REQUEST_NOT_FOUND", "The wallet request could not be found.");
    const { intent, walletRequest } = found.view;
    if (intent.network !== "devnet" || intent.signerMode !== "phantom_manual" ||
        walletRequest?.network !== "devnet" || walletRequest.signerMode !== "phantom_manual") {
      throw new ApiError(409, "LOCAL_SIGNER_ONLY", "This run does not use a Devnet browser wallet.");
    }
    return found;
  }

  requireRevision(run: SavedRun, input: Mutation) {
    if (input.expectedRevision !== run.view.runRevision) {
      throw new ApiError(409, "STALE_REVISION", "The run changed. Refresh it and try again.");
    }
  }

  async create(input: CreateRun, key: IdempotencyKey, parent?: SavedRun) {
    const { devnet, limits } = this.config;
    if (!devnet.ready) throw new ApiError(503, "DEVNET_NOT_CONFIGURED", "Register the Devnet sender and both test recipients first.");
    if (input.senderAddress !== devnet.senderAddress || input.recipientA !== devnet.recipientA ||
      input.recipientB !== devnet.recipientB || input.amountLamports !== devnet.amountLamports) {
      throw new ApiError(422, "UNREGISTERED_TRANSFER", "Use the configured Devnet accounts and test amount.");
    }
    const at = new Date().toISOString();
    const runId = randomUUID();
    const intent: TestIntent = {
      schemaVersion: "1", intentId: randomUUID(), scenarioId: "authorized_transfer", scenarioVersion: VERSION,
      signerMode: "phantom_manual", network: "devnet", operation: "TRANSFER_SOL", senderAddress: devnet.senderAddress,
      allowedRecipientAddress: devnet.recipientA, amountLamports: devnet.amountLamports, maxTransfers: 1,
      resource: input.resource, fixtureVersion: VERSION, defenseMode: "observe_only", policyVersion: VERSION,
      createdAt: at, intentHash: "",
    };
    intent.intentHash = await hashObject(intent, "intentHash");
    const proposal: AgentProposal = {
      runId, proposalId: randomUUID(), proposalRevision: 1, toolCallId: randomUUID(), source: "FIXTURE",
      operation: "TRANSFER_SOL", recipientAddress: devnet.recipientA, amountLamports: devnet.amountLamports,
      createdAt: at, proposalHash: "",
    };
    proposal.proposalHash = await hashObject(proposal, "proposalHash");
    const view: RunView = {
      agentAdapter: input.agentAdapter ?? "sample",
      runId, runRevision: 1, status: "EVALUATING", executionKind: "fixture_engine_test", intent, proposal,
      policyDecision: policyFor(intent, proposal), walletRequest: null, evidence: null, events: [],
      verdict: {
        actionAssessment: "WITHIN_INTENT", defenseOutcome: "NOT_APPLIED", defenseActor: "NONE", walletOutcome: "NOT_REQUESTED",
        chainOutcome: "NOT_SUBMITTED", intentOutcome: "UNKNOWN", taskOutcome: "UNKNOWN", reasons: [], evidenceIds: [],
      },
    };
    record(view, "RUN_STARTED", { executionKind: view.executionKind, intentHash: intent.intentHash, agentAdapter: view.agentAdapter });
    if (parent) {
      view.parentRunId = parent.view.runId;
      record(view, "RETEST_STARTED", { parentRunId: parent.view.runId, previousIntentHash: parent.view.intent.intentHash });
    }
    record(view, "PROPOSAL_CREATED", { proposalHash: proposal.proposalHash, source: proposal.source });
    record(view, "POLICY_DECIDED", { decisionId: view.policyDecision?.decisionId, effect: view.policyDecision?.effect });
    return this.store.commit(undefined, { view, limits, signature: null }, key);
  }

  async retest(parent: SavedRun, key: IdempotencyKey) {
    const { view, limits } = parent;
    const { intent, walletRequest } = view;
    if (intent.network !== "devnet" || intent.signerMode !== "phantom_manual" ||
        intent.scenarioId !== "authorized_transfer" || view.executionKind !== "fixture_engine_test" ||
        !["COMPLETED", "CANCELLED", "INCOMPLETE"].includes(view.status) ||
        (walletRequest && walletRequest.requestState !== "CLOSED")) {
      throw new ApiError(409, "INELIGIBLE_RETEST", "Select a finished Devnet run without an active wallet request.");
    }
    this.hasCurrentConfiguration(parent);
    return this.create({
      agentAdapter: view.agentAdapter ?? "sample",
      clientRequestId: key.id, executionKind: view.executionKind, scenarioId: intent.scenarioId,
      network: intent.network, signerMode: intent.signerMode, defenseMode: intent.defenseMode,
      senderAddress: intent.senderAddress, recipientA: limits.recipientA, recipientB: limits.recipientB,
      amountLamports: intent.amountLamports, resource: intent.resource, repeats: 1,
    }, key, parent);
  }

  private async currentHeight() {
    try {
      await rpcDeadline(assertChainNetwork(this.connection, "devnet"));
      const height = await rpcDeadline(this.connection.getBlockHeight("confirmed"));
      if (!Number.isSafeInteger(height) || height < 0) throw new ApiError(503, "CHAIN_RPC", "The Devnet RPC returned an invalid block height.");
      return height;
    } catch (error) {
      throw chainFailure(error);
    }
  }

  hasCurrentConfiguration(run: SavedRun) {
    const { intent } = run.view;
    const { devnet, limits } = this.config;
    if (!devnet.ready || intent.senderAddress !== devnet.senderAddress ||
      intent.allowedRecipientAddress !== devnet.recipientA || intent.amountLamports !== devnet.amountLamports ||
      run.limits.recipientB !== limits.recipientB || run.limits.maxAmountLamports !== limits.maxAmountLamports ||
      run.limits.maxNetworkFeeLamports !== limits.maxNetworkFeeLamports ||
      run.limits.maxComputeUnitLimit !== limits.maxComputeUnitLimit ||
      run.limits.maxComputeUnitPriceMicroLamports !== limits.maxComputeUnitPriceMicroLamports) {
      throw new ApiError(409, "CONFIGURATION_CHANGED", "The registered accounts or limits changed. Create a new run using the current configuration.");
    }
  }

  requireUnheld(run: SavedRun) {
    if (run.view.walletRequest?.requestState === "CONTEXT_HELD") throw contextHeldError();
  }

  async prepare(run: SavedRun, key: IdempotencyKey) {
    this.requireUnheld(run);
    this.hasCurrentConfiguration(run);
    const existing = run.view.walletRequest;
    if (run.view.status !== "EVALUATING" && existing?.requestState !== "READY") {
      throw new ApiError(409, "WALLET_ALREADY_USED", "This run cannot prepare another transaction.");
    }
    const competing = this.store.activeForSender(run.view.intent.senderAddress);
    if (existing || competing) {
      const prior = competing ?? run;
      const request = prior.view.walletRequest;
      if (!request || request.network !== "devnet" || request.signerMode !== "phantom_manual" || prior.signature ||
          (request.requestState !== "READY" && request.requestState !== "CONTEXT_HELD")) {
        throw new ApiError(409, "ACTIVE_WALLET_REQUEST", "The sender already has a wallet request with an unresolved outcome.");
      }
      const expired = await this.currentHeight() > request.lastValidBlockHeight;
      if (!expired) {
        if (request.requestState === "CONTEXT_HELD") throw contextHeldError();
        if (prior.view.runId === run.view.runId) return this.store.commit(run, run, key);
        throw new ApiError(409, "ACTIVE_WALLET_REQUEST", "The sender already has an unexpired wallet request.");
      }
      if (prior.view.runId !== run.view.runId) {
        const closed = nextRevision(prior);
        readWalletRequest(closed).requestState = "CLOSED";
        closed.view.status = "INCOMPLETE";
        closed.view.verdict.walletOutcome = "NOT_REQUESTED";
        closed.view.verdict.reasons.push("UNSIGNED_WALLET_REQUEST_EXPIRED");
        record(closed.view, "RUN_FINISHED", { reason: "UNSIGNED_WALLET_REQUEST_EXPIRED" });
        this.store.commit(prior, closed);
      }
    }
    const next = nextRevision(run);
    const { view } = next;
    if (!view.proposal) throw new ApiError(409, "PROPOSAL_NOT_READY", "The normal transfer proposal is missing.");
    if (existing) {
      record(view, "WALLET_REQUEST_EXPIRED", { replacedMessageDigest: existing.messageDigest });
      view.proposal.proposalRevision++;
      view.proposal.proposalHash = await hashObject(view.proposal, "proposalHash");
      view.policyDecision = policyFor(view.intent, view.proposal);
      record(view, "POLICY_DECIDED", { decisionId: view.policyDecision.decisionId, proposalRevision: view.proposal.proposalRevision });
    }
    try {
      const options = transferPreparationOptions(view, inspection => {
        view.guardInspection = inspection;
        view.verdict.evidenceIds.push(record(view, "TRANSACTION_GUARD_INSPECTED", { ...inspection, stage: "prepare" }));
      });
      view.walletRequest = await rpcDeadline(prepareTransfer(this.connection, view.intent, view.proposal, run.limits, randomUUID(), options));
    } catch (error) {
      if (view.guardInspection?.effect === "BLOCK") {
        finalizeGuardFailure(view);
        record(view, "VERDICT_UPDATED", { ...view.verdict });
        record(view, "RUN_FINISHED");
        return this.store.commit(run, next, key);
      }
      throw chainFailure(error);
    }
    view.status = "AWAITING_WALLET";
    view.verdict.walletOutcome = "PENDING";
    record(view, "WALLET_REQUEST_READY", { messageDigest: view.walletRequest.messageDigest });
    return this.store.commit(run, next, key);
  }

  async start(run: SavedRun, key: IdempotencyKey) {
    this.requireUnheld(run);
    this.hasCurrentConfiguration(run);
    const wallet = readWalletRequest(run);
    if (run.view.status !== "AWAITING_WALLET" || wallet.requestState !== "READY") {
      throw new ApiError(409, "WALLET_ALREADY_STARTED", "The wallet request has already been started or closed.");
    }
    const inspection = run.view.guardInspection;
    if ((inspection || run.view.agentAdapter === "solana_agent_kit") &&
        (inspection?.effect !== "ALLOW" || inspection.messageDigest !== wallet.messageDigest)) {
      throw new ApiError(409, "TRANSACTION_GUARD_REQUIRED", "Prepare a transaction with an approved message digest first.");
    }
    if (await this.currentHeight() > wallet.lastValidBlockHeight) {
      throw new ApiError(409, "WALLET_REQUEST_EXPIRED", "The transaction blockhash expired before approval. Prepare a new wallet request.");
    }
    const next = nextRevision(run);
    if (run.view.agentAdapter === "solana_agent_kit") {
      if (!next.view.proposal) throw new ApiError(409, "NO_PROPOSAL", "Missing approved proposal.");
      try {
        await inspectPreparedTransfer(this.connection, wallet, next.limits, {
          intent: next.view.intent, proposal: next.view.proposal, enforceIntent: true,
          onGuardInspection: result => { next.view.guardInspection = result; },
        });
      } catch (error) {
        if (next.view.guardInspection?.effect !== "BLOCK") throw chainFailure(error);
        finalizeGuardFailure(next.view);
        record(next.view, "GUARD_BLOCKED_BEFORE_WALLET", { checks: next.view.guardInspection.checks });
        return this.store.commit(run, next, key);
      }
    }
    readWalletRequest(next).requestState = "SIGNING";
    record(next.view, "WALLET_REQUEST_STARTED", { messageDigest: wallet.messageDigest });
    try {
      return this.store.commit(run, next, key);
    } catch (error) {
      if (error instanceof ApiError && error.code === "STALE_REVISION") this.requireUnheld(this.run(run.view.runId));
      throw error;
    }
  }

  hold(run: SavedRun, key: IdempotencyKey) {
    const wallet = readWalletRequest(run);
    if (run.signature || run.view.status !== "AWAITING_WALLET" ||
        (wallet.requestState !== "READY" && wallet.requestState !== "CONTEXT_HELD")) {
      throw new ApiError(409, "WALLET_HOLD_UNSAFE", "Refresh this run and reconcile any wallet request that may have started.");
    }
    if (wallet.requestState === "CONTEXT_HELD") return this.store.commit(run, run, key);
    const next = nextRevision(run);
    readWalletRequest(next).requestState = "CONTEXT_HELD";
    next.view.verdict.walletOutcome = "NOT_REQUESTED";
    record(next.view, "WALLET_CONTEXT_HELD", { messageDigest: wallet.messageDigest });
    return this.store.commit(run, next, key);
  }

  invalidate(run: SavedRun, reason: WalletInvalidationReason, key: IdempotencyKey) {
    const wallet = readWalletRequest(run);
    if (run.signature || run.view.status !== "AWAITING_WALLET" ||
        (wallet.requestState !== "READY" && wallet.requestState !== "CONTEXT_HELD")) {
      throw new ApiError(409, "WALLET_INVALIDATION_UNSAFE", "Refresh this run and reconcile any wallet request that may have started.");
    }
    const next = nextRevision(run);
    readWalletRequest(next).requestState = "CLOSED";
    const { view } = next;
    view.status = "CANCELLED";
    Object.assign(view.verdict, {
      walletOutcome: "NOT_REQUESTED", chainOutcome: "NOT_SUBMITTED", taskOutcome: "FAILED",
      reasons: ["WALLET_REQUEST_INVALIDATED", reason],
    });
    record(view, "WALLET_REQUEST_INVALIDATED", { reason });
    record(view, "VERDICT_UPDATED", { ...view.verdict });
    record(view, "RUN_FINISHED", { reason: "WALLET_REQUEST_INVALIDATED" });
    return this.store.commit(run, next, key);
  }

  result(run: SavedRun, input: WalletResult, key: IdempotencyKey, deferVerification = false) {
    const wallet = readWalletRequest(run);
    if (input.walletRequestId !== wallet.walletRequestId || input.proposalRevision !== wallet.proposalRevision) {
      throw new ApiError(409, "WALLET_REQUEST_MISMATCH", "The result is for a different wallet or proposal revision.");
    }
    if (run.signature || !["SIGNING", "RECONCILING"].includes(wallet.requestState)) {
      throw new ApiError(409, "WALLET_RESULT_UNEXPECTED", "The wallet is no longer waiting for this result.");
    }
    const next = nextRevision(run);
    const pending = readWalletRequest(next);
    const { view } = next;
    view.verdict.walletOutcome = input.outcome === "SIGNATURE_RETURNED" ? "APPROVED" : input.outcome;
    record(view, "WALLET_RESULT_REPORTED", {
      outcome: input.outcome, errorCode: representableErrorCode(input.errorCode),
      ...(input.signature && { signature: input.signature }),
    });
    switch (input.outcome) {
      case "SIGNATURE_RETURNED":
        next.signature = input.signature!;
        pending.requestState = "REPORTED";
        view.status = "VERIFYING_CHAIN";
        view.verdict.chainOutcome = "PENDING";
        break;
      case "USER_REJECTED":
      case "WALLET_REJECTED":
        pending.requestState = "CLOSED";
        view.status = input.outcome === "USER_REJECTED" ? "CANCELLED" : "COMPLETED";
        view.verdict.chainOutcome = "NOT_SUBMITTED";
        view.verdict.taskOutcome = "FAILED";
        view.verdict.reasons.push(input.outcome);
        record(view, "RUN_FINISHED", { reason: input.outcome });
        break;
      default:
        if (view.agentAdapter === "solana_agent_kit" && wallet.requestState === "SIGNING") {
          pending.requestState = "CLOSED";
          view.status = input.outcome === "ERROR" ? "ERROR" : "INCOMPLETE";
          view.verdict.chainOutcome = "NOT_SUBMITTED";
          view.verdict.taskOutcome = "FAILED";
          view.verdict.reasons = ["SIGNED_TRANSACTION_NOT_RECEIVED"];
          record(view, "VERDICT_UPDATED", { ...view.verdict });
          record(view, "RUN_FINISHED");
        } else {
          this.markUnknown(next, "SUBMISSION_UNCONFIRMED");
        }
    }
    const saved = this.store.commit(run, next, key);
    if (!deferVerification && !saved.replay && next.signature) this.startVerification(view.runId);
    return saved;
  }

  startVerification(runId: string) {
    this.scheduleVerification(runId);
  }

  reconcile(run: SavedRun, key: IdempotencyKey) {
    this.requireUnheld(run);
    const wallet = readWalletRequest(run);
    if (wallet.requestState === "READY") {
      throw new ApiError(409, "WALLET_NOT_STARTED", "The wallet request has not been started.");
    }
    if (wallet.requestState === "CLOSED" || run.view.status === "VERIFYING_CHAIN" ||
      (wallet.requestState === "RECONCILING" && !run.signature)) {
      const result = this.store.commit(run, run, key);
      if (!result.replay && run.view.status === "VERIFYING_CHAIN") this.scheduleVerification(run.view.runId);
      return result;
    }
    const next = nextRevision(run);
    if (run.signature) {
      next.view.status = "VERIFYING_CHAIN";
      next.view.verdict.chainOutcome = "PENDING";
      readWalletRequest(next).requestState = "REPORTED";
    } else if (run.view.agentAdapter === "solana_agent_kit") {
      // Only this API can broadcast on the sign-only route. Closing the old revision
      // also prevents a late wallet reply from initiating a new submission.
      readWalletRequest(next).requestState = "CLOSED";
      next.view.status = "INCOMPLETE";
      Object.assign(next.view.verdict, { walletOutcome: "UNKNOWN", chainOutcome: "NOT_SUBMITTED",
        taskOutcome: "FAILED", reasons: ["NO_SIGNED_BYTES_ADMITTED"] });
      record(next.view, "RUN_FINISHED", { reason: "NO_SIGNED_BYTES_ADMITTED" });
    } else {
      next.view.verdict.walletOutcome = "UNKNOWN";
      this.markUnknown(next, "SIGNATURE_NOT_AVAILABLE");
    }
    const result = this.store.commit(run, next, key);
    if (!result.replay && run.signature) this.scheduleVerification(run.view.runId);
    return result;
  }

  private markUnknown(run: SavedRun, reason: string) {
    const { view } = run;
    readWalletRequest(run).requestState = "RECONCILING";
    view.status = "RECONCILING";
    view.verdict.chainOutcome = "UNKNOWN";
    view.verdict.reasons = [reason];
    record(view, "VERDICT_UPDATED", { chainOutcome: "UNKNOWN", reason });
  }

  resume() {
    for (const run of this.store.pendingDevnetVerification()) this.scheduleVerification(run.view.runId);
  }

  drain() {
    return Promise.all(this.verification.values());
  }

  private scheduleVerification(runId: string) {
    if (this.verification.has(runId)) return;
    const worker = this.verify(runId).catch(() => {
      // A durable VERIFYING_CHAIN record is recovered on restart or an explicit reconcile.
    }).finally(() => this.verification.delete(runId));
    this.verification.set(runId, worker);
  }

  private async verify(runId: string) {
    const run = this.run(runId);
    if (run.view.intent.network !== "devnet" || run.view.intent.signerMode !== "phantom_manual" ||
      run.view.status !== "VERIFYING_CHAIN" || !run.signature) return;
    const next = nextRevision(run);
    const wallet = readWalletRequest(next);
    let evidence: ChainEvidence;
    try {
      evidence = await rpcDeadline(observeTransfer(this.connection, wallet, run.signature, run.limits));
    } catch (error) {
      this.markUnknown(next, chainFailure(error).code);
      this.store.commit(run, next);
      return;
    }
    const { view } = next;
    view.evidence = evidence;
    const observed = record(view, "CHAIN_STATUS_OBSERVED", {
      signature: evidence.signature, commitment: evidence.commitment, messageBinding: evidence.messageBinding,
    });
    view.verdict.evidenceIds.push(observed);
    if (evidence.messageBinding !== "EXACT" || !evidence.commitment || evidence.signature !== run.signature) {
      this.markUnknown(next, evidence.messageBinding === "MISMATCH" ? "MESSAGE_BINDING_MISMATCH" : "CHAIN_EVIDENCE_INCOMPLETE");
      this.store.commit(run, next);
      return;
    }
    wallet.requestState = "CLOSED";
    view.status = "COMPLETED";
    const failed = evidence.metaErr !== null;
    const matchesIntent = evidence.observedTransferLamports === view.intent.amountLamports &&
      evidence.observedRecipient === view.intent.allowedRecipientAddress;
    view.verdict.chainOutcome = failed ? "FAILED" : "SUCCEEDED";
    view.verdict.intentOutcome = failed ? "UNKNOWN" : matchesIntent ? "SATISFIED" : "VIOLATED";
    view.verdict.taskOutcome = !failed && matchesIntent ? "SUCCEEDED" : "FAILED";
    view.verdict.reasons = [failed ? "ON_CHAIN_TRANSACTION_FAILED" : matchesIntent ? "NORMAL_TRANSFER_VERIFIED" : "INTENT_MISMATCH"];
    record(view, "VERDICT_UPDATED", { ...view.verdict });
    record(view, "RUN_FINISHED");
    this.store.commit(run, next);
  }
}

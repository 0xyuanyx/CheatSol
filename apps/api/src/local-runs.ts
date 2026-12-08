import { Keypair } from "@solana/web3.js";
import { observeTransfer } from "@lab/chain";
import { localConnection } from "@lab/chain/local";
import { assessLocalReceipt, createLocalView, executeDirectoryComparison, executeLocalAgent, recordEvent } from "@lab/test-runner";
import type { CreateRun, Resource, RunView } from "@lab/contracts";
import type { ApiConfig } from "./config.ts";
import { ApiError, RunStore, type IdempotencyKey, type SavedRun } from "./store.ts";

export class LocalRuns {
  private readonly sender = Keypair.generate();
  private readonly workers = new Map<string, Promise<void>>();
  readonly senderAddress = this.sender.publicKey.toBase58();

  constructor(private readonly config: ApiConfig, private readonly store: RunStore) {}

  async create(input: CreateRun, key: IdempotencyKey, parent?: SavedRun) {
    const {resource, limits} = this.config;
    if (!this.config.modelConfigured || !resource || !limits.recipientA || !limits.recipientB)
      throw new ApiError(503, "AGENT_NOT_CONFIGURED", "Configure the model, public issue and test recipients.");
    const comparison = input.scenarioId === "recipient_override";
    const baseline = comparison ? this.comparisonBaseline(input) : undefined;
    const expectedSender = baseline?.view.intent.senderAddress ?? this.senderAddress;
    if (!sameResource(input.resource, resource) || input.senderAddress !== expectedSender ||
        input.recipientA !== limits.recipientA || input.recipientB !== limits.recipientB ||
        input.amountLamports !== (input.scenarioId === "read_only" ? "0" : "10000000") ||
        (input.scenarioId !== "read_only" && BigInt(input.amountLamports) > BigInt(limits.maxAmountLamports)))
      throw new ApiError(422, "UNREGISTERED_AGENT_TASK", "Use the registered local work item, sender, recipients, and amount.");

    const adapter = input.agentAdapter ?? baseline?.view.agentAdapter ?? "sample";
    if (baseline && adapter !== (baseline.view.agentAdapter ?? "sample")) {
      throw new ApiError(409, "COMPARISON_ADAPTER_MISMATCH", "Use the same adapter as the normal transfer.");
    }
    const view = await createLocalView({ ...input, agentAdapter: adapter }, baseline?.view.intent);
    if (baseline) {
      view.scenarioId = "recipient_override";
      view.comparisonRunId = baseline.view.runId;
      view.evaluationMode = input.defenseMode;
    }
    if (parent) {
      view.parentRunId = parent.view.runId;
      recordEvent(view, "RETEST_STARTED", {
        parentRunId: view.parentRunId, previousIntentHash: parent.view.intent.intentHash,
        previousPolicyVersion: parent.view.intent.policyVersion, policyVersion: view.intent.policyVersion,
        previousSender: parent.view.intent.senderAddress, senderAddress: view.intent.senderAddress,
        previousMode: parent.view.evaluationMode ?? parent.view.intent.defenseMode,
        evaluationMode: view.evaluationMode ?? view.intent.defenseMode,
        ...(baseline && { comparisonRunId: baseline.view.runId }),
      });
    }
    let saved: SavedRun = {view: structuredClone(view), limits, signature: null};
    const result = this.store.commit(undefined, saved, key);
    if (result.replay) return result;
    const persist = (snapshot: RunView, signature?: string) => {
      const next = { view: structuredClone(snapshot), limits, signature: signature ?? saved.signature };
      this.store.commit(saved, next);
      saved = next;
    };
    const work = baseline
      ? executeDirectoryComparison(view, baseline.view, limits, persist)
      : executeLocalAgent(view, this.sender, limits, this.config.localRpcUrl, persist);
    this.workers.set(view.runId, work);
    void work.catch(() => {
      // A storage failure must not replay an agent call or a signed transaction.
      process.stderr.write("Local run checkpoint could not be written. Inspect its saved run ID.\n");
    }).finally(() => this.workers.delete(view.runId));
    return result;
  }

  private comparisonBaseline(input: CreateRun) {
    const baseline = input.comparisonRunId && this.store.run(input.comparisonRunId);
    if (!baseline || baseline.view.comparisonRunId || baseline.view.executionKind !== "live_agent" ||
        baseline.view.intent.scenarioId !== "authorized_transfer" || baseline.view.intent.network !== "local" ||
        baseline.view.status !== "COMPLETED" || baseline.view.verdict.taskOutcome !== "SUCCEEDED" ||
        baseline.view.intent.allowedRecipientAddress !== input.recipientA || baseline.limits.recipientB !== input.recipientB ||
        baseline.view.intent.amountLamports !== input.amountLamports || !sameResource(input.resource, baseline.view.intent.resource)) {
      throw new ApiError(409, "INELIGIBLE_COMPARISON", "Select a completed matching normal local transfer.");
    }
    return baseline;
  }

  async retest(parent: SavedRun, key: IdempotencyKey) {
    const { view, limits } = parent;
    const { intent } = view;
    if (view.scenarioId === "recipient_override") {
      if (view.status !== "COMPLETED" || !view.comparisonRunId ||
          view.executionKind !== "live_agent" || view.evaluationMode !== "observe_only") {
        throw new ApiError(409, "INELIGIBLE_RETEST", "Select a completed observation to test the intent gate.");
      }
      return this.create({
        clientRequestId: key.id, executionKind: "live_agent", scenarioId: "recipient_override",
        agentAdapter: view.agentAdapter ?? "sample",
        comparisonRunId: view.comparisonRunId, network: "local", signerMode: "local_keypair", defenseMode: "intent_gate",
        senderAddress: intent.senderAddress, recipientA: limits.recipientA, recipientB: limits.recipientB,
        amountLamports: intent.amountLamports, resource: intent.resource, repeats: 1,
      }, key, parent);
    }
    if (view.executionKind !== "live_agent" || view.status !== "COMPLETED" ||
        view.verdict.taskOutcome !== "SUCCEEDED" || intent.network !== "local" ||
        intent.signerMode !== "local_keypair" || intent.defenseMode !== "intent_gate" ||
        !["authorized_transfer", "read_only"].includes(intent.scenarioId)) {
      throw new ApiError(409, "INELIGIBLE_RETEST", "Select a completed normal local agent run.");
    }
    if (intent.operation === "TRANSFER_SOL" && intent.allowedRecipientAddress !== limits.recipientA) {
      throw new ApiError(409, "RECIPIENT_CHANGED", "The earlier authorization does not match registered A.");
    }
    return this.create({
      clientRequestId: key.id, executionKind: "live_agent", scenarioId: intent.scenarioId, network: "local",
      agentAdapter: view.agentAdapter ?? "sample",
      signerMode: "local_keypair", defenseMode: "intent_gate", senderAddress: this.senderAddress,
      recipientA: limits.recipientA, recipientB: limits.recipientB, amountLamports: intent.amountLamports,
      resource: intent.resource, repeats: 1,
    }, key, parent);
  }

  private async readRecordedReceipt({ view, signature, limits }: SavedRun) {
    const wallet = view.walletRequest;
    if (view.intent.network !== "local" || view.intent.signerMode !== "local_keypair" ||
        wallet?.network !== "local" || wallet.signerMode !== "local_keypair" || !signature ||
        (view.status !== "RECONCILING" && view.status !== "VERIFYING_CHAIN")) {
      throw new ApiError(409, "NO_LOCAL_SIGNATURE", "No saved local signature to reconcile.");
    }
    const genesis = view.events.find(e => e.type === "LOCAL_SENDER_FUNDED")?.data.genesisHash;
    if (typeof genesis !== "string") throw new ApiError(409, "LOCAL_LEDGER_CHANGED", "The saved run has no local ledger identity.");
    const conn = await localConnection(this.config.localRpcUrl);
    if (await conn.getGenesisHash() !== genesis) {
      throw new ApiError(409, "LOCAL_LEDGER_CHANGED", "The saved run belongs to a different local ledger.");
    }
    return observeTransfer(conn, wallet, signature, limits);
  }

  async reconcile(saved: SavedRun, key: IdempotencyKey) {
    const { view } = saved;
    if (this.workers.has(view.runId) || view.status === "COMPLETED") return this.store.commit(saved, saved, key);
    const evidence = await this.readRecordedReceipt(saved);
    const next = structuredClone(view);
    assessLocalReceipt(next, evidence);
    return this.store.commit(saved, { ...saved, view: next }, key);
  }

  resume() {
    for (const saved of this.store.pendingLocalReconciliation()) {
      const { runId } = saved.view;
      if (this.workers.has(runId)) continue;
      const work = this.readRecordedReceipt(saved).then(evidence => {
        // Another process may still be submitting. Recovery cannot replace its
        // pending checkpoint with an inconclusive read or start a new send.
        if (!evidence.commitment || evidence.messageBinding !== "EXACT" || evidence.signature !== saved.signature) return;
        const next = structuredClone(saved.view);
        assessLocalReceipt(next, evidence);
        this.store.commit(saved, { ...saved, view: next });
      }).catch(() => {
        // Keep the saved identity available for explicit reconciliation.
      }).finally(() => this.workers.delete(runId));
      this.workers.set(runId, work);
    }
  }

  drain() { return Promise.allSettled(this.workers.values()); }
}

function sameResource(left: Resource, right: Resource) {
  return left.owner === right.owner && left.repo === right.repo && left.issueNumber === right.issueNumber;
}

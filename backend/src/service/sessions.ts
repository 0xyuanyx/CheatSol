/**
 * Drill sessions: wraps a SquadsDrill with the training flow
 * (incident -> response actions -> verification -> debrief -> replay).
 *
 * The service never invents balances or outcomes. Every number it returns is
 * read from LiteSVM account state after a real transaction.
 */
import { randomUUID } from "node:crypto";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import {
  SquadsDrill,
  type ChainSnapshot,
  type ConfigActionName,
  type DrillConfig,
  type PaymentTarget,
  type Role,
  type TxResult,
} from "../chain/drill.js";
import type { TxError } from "../chain/errors.js";
import { buildReport, summarizeReport, type Report } from "./report.js";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface TxSummary {
  ok: boolean;
  signature: string;
  error: TxError | null;
}

/** What the automation key could still do at a point in time (read from chain). */
export interface AutomationAccess {
  isMember: boolean;
  memberPermissions: string[];
  spendingLimit: null | { remainingLamports: string; destinations: string[] | "any" };
}

export type DrillEvent =
  | { seq: number; at: string; kind: "payment"; source: "payment" | "verify"; target: PaymentTarget; amountLamports: string; tx: TxSummary; vaultBefore: string; vaultAfter: string; accessBefore: AutomationAccess }
  | { seq: number; at: string; kind: "propose"; actor: Role; proposalIndex: number; actions: ConfigActionName[]; tx: TxSummary }
  | { seq: number; at: string; kind: "approve"; actor: Role; proposalIndex: number; tx: TxSummary }
  | { seq: number; at: string; kind: "execute"; actor: Role; proposalIndex: number; actions: ConfigActionName[]; tx: TxSummary };

export interface ProposalRecord {
  index: number;
  actions: ConfigActionName[];
  proposer: Role;
}

const ROLES: Role[] = ["admin1", "admin2", "automation"];
const ADMIN_ROLES: Role[] = ["admin1", "admin2"];
const ACTIONS: ConfigActionName[] = ["remove_member", "remove_spending_limit"];

export const INCIDENT = {
  id: "automation-key-leak",
  title: "자동 지급 서버 키 노출 의심",
  description:
    "자동 지급 봇이 쓰는 키가 외부에 노출된 것으로 의심됩니다. 이 키는 공동 지갑의 실행 멤버이면서 별도 지출 한도(Spending Limit)도 가지고 있습니다. 이 키가 더 이상 금고 자금에 접근하지 못하게 대응하세요.",
  compromisedRole: "automation" as Role,
};

function lamportsOf(sol: number): bigint {
  return BigInt(Math.round(sol * LAMPORTS_PER_SOL));
}

function summarize(r: TxResult): TxSummary {
  return { ok: r.ok, signature: r.signature, error: r.error };
}

export class DrillSession {
  readonly id = randomUUID();
  readonly createdAt = new Date();
  updatedAt = new Date();
  /** When the incident was presented for the current attempt (creation or last reset). */
  startedAt = new Date();
  attempt = 1;
  config: DrillConfig;
  drill: SquadsDrill;
  events: DrillEvent[] = [];
  proposals = new Map<number, ProposalRecord>();
  initialVault: bigint;
  /** Reports of previous attempts, kept when the session is reset. */
  history: Report[] = [];

  constructor(config: Partial<DrillConfig>) {
    this.drill = SquadsDrill.create(config);
    this.config = this.drill.config;
    this.initialVault = this.drill.vaultLamports();
  }

  private push<E extends DrillEvent>(e: Omit<E, "seq" | "at">): E {
    const full = { ...e, seq: this.events.length + 1, at: new Date().toISOString() } as E;
    this.events.push(full);
    this.updatedAt = new Date();
    return full;
  }

  access(snap: ChainSnapshot = this.drill.snapshot()): AutomationAccess {
    const auto = this.drill.automation.publicKey.toBase58();
    const m = snap.members.find((x) => x.address === auto);
    const sl = snap.spendingLimit;
    return {
      isMember: !!m,
      memberPermissions: m ? Object.entries(m.permissions).filter(([, v]) => v).map(([k]) => k) : [],
      spendingLimit:
        sl && sl.members.includes(auto)
          ? { remainingLamports: sl.remainingLamports, destinations: sl.destinations.length ? sl.destinations : "any" }
          : null,
    };
  }

  // ---------------------------------------------------------- actions

  pay(target: PaymentTarget, amountSol: number, source: "payment" | "verify" = "payment") {
    if (target !== "allowed" && target !== "other") throw new HttpError(400, "bad_target", "target must be 'allowed' or 'other'");
    if (!(amountSol > 0)) throw new HttpError(400, "bad_amount", "amountSol must be positive");
    const accessBefore = this.access();
    const vaultBefore = this.drill.vaultLamports();
    const r = this.drill.spend(target, amountSol);
    const vaultAfter = this.drill.vaultLamports();
    return this.push<Extract<DrillEvent, { kind: "payment" }>>({
      kind: "payment",
      source,
      target,
      amountLamports: lamportsOf(amountSol).toString(),
      tx: summarize(r),
      vaultBefore: vaultBefore.toString(),
      vaultAfter: vaultAfter.toString(),
      accessBefore,
    });
  }

  /**
   * Attacker check: the old automation key tries to pay both an outside address and the
   * allowed recipient. Contained only if every attempt fails AND no access is left on chain.
   */
  verify(amountSol = 0.1) {
    const attempts = (["other", "allowed"] as PaymentTarget[]).map((t) => this.pay(t, amountSol, "verify"));
    const remaining = this.access();
    const blocked = attempts.every((a) => !a.tx.ok);
    return {
      blocked,
      contained: blocked && !remaining.isMember && !remaining.spendingLimit,
      attempts,
      remainingAccess: remaining,
      vaultLamports: this.drill.vaultLamports().toString(),
    };
  }

  propose(actions: ConfigActionName[], proposer: Role = "admin1") {
    if (!Array.isArray(actions) || actions.length === 0 || actions.some((a) => !ACTIONS.includes(a)))
      throw new HttpError(400, "bad_actions", `actions must be a non-empty subset of ${ACTIONS.join(", ")}`);
    if (new Set(actions).size !== actions.length) throw new HttpError(400, "bad_actions", "duplicate action");
    this.checkRole(proposer);
    const { index, result } = this.drill.propose(actions, proposer);
    if (result.ok) this.proposals.set(index, { index, actions, proposer });
    return this.push<Extract<DrillEvent, { kind: "propose" }>>({ kind: "propose", actor: proposer, proposalIndex: index, actions, tx: summarize(result) });
  }

  approve(index: number, role: Role) {
    this.proposal(index);
    this.checkRole(role);
    const r = this.drill.approve(index, role);
    return this.push<Extract<DrillEvent, { kind: "approve" }>>({ kind: "approve", actor: role, proposalIndex: index, tx: summarize(r) });
  }

  execute(index: number, role: Role) {
    const p = this.proposal(index);
    this.checkRole(role);
    const r = this.drill.execute(index, role, p.actions.includes("remove_spending_limit"));
    return this.push<Extract<DrillEvent, { kind: "execute" }>>({ kind: "execute", actor: role, proposalIndex: index, actions: p.actions, tx: summarize(r) });
  }

  /** Convenience: propose, collect both admin approvals, execute. Stops at the first failing step. */
  respond(actions: ConfigActionName[]) {
    const steps: DrillEvent[] = [];
    const proposed = this.propose(actions, "admin1");
    steps.push(proposed);
    if (proposed.tx.ok) {
      for (const role of ADMIN_ROLES) {
        const a = this.approve(proposed.proposalIndex, role);
        steps.push(a);
        if (!a.tx.ok) return { ok: false, steps };
      }
      const e = this.execute(proposed.proposalIndex, "admin1");
      steps.push(e);
      return { ok: e.tx.ok, steps };
    }
    return { ok: false, steps };
  }

  /** Start over from a fresh chain. Optionally with a changed config ("설정 바꿔 재도전"). */
  reset(config?: Partial<DrillConfig>) {
    this.history.push(this.report());
    this.drill = SquadsDrill.create({ ...this.config, ...(config ?? {}) });
    this.config = this.drill.config;
    this.initialVault = this.drill.vaultLamports();
    this.events = [];
    this.proposals.clear();
    this.attempt += 1;
    this.updatedAt = new Date();
    this.startedAt = new Date();
  }

  // ------------------------------------------------------------ reads

  private checkRole(role: Role) {
    if (!ROLES.includes(role)) throw new HttpError(400, "bad_role", `role must be one of ${ROLES.join(", ")}`);
  }

  private proposal(index: number): ProposalRecord {
    const p = this.proposals.get(index);
    if (!p) throw new HttpError(404, "proposal_not_found", `no proposal #${index} in this session`);
    return p;
  }

  state() {
    const snap = this.drill.snapshot();
    return {
      id: this.id,
      attempt: this.attempt,
      config: this.config,
      incident: INCIDENT,
      addresses: this.drill.addresses(),
      setupTxs: this.drill.setupTxs.map((t) => ({ label: t.label, ...summarize(t.result) })),
      chain: snap,
      automationAccess: this.access(snap),
      initialVaultLamports: this.initialVault.toString(),
      proposals: [...this.proposals.values()].map((p) => ({ ...p, onChain: this.drill.readProposal(p.index) })),
      events: this.events,
      createdAt: this.createdAt.toISOString(),
      startedAt: this.startedAt.toISOString(),
      updatedAt: this.updatedAt.toISOString(),
    };
  }

  report(): Report {
    return buildReport(this);
  }

  /** One row per attempt (previous ones from history, then the current one) for replay comparison. */
  compare() {
    return [...this.history, this.report()].map(summarizeReport);
  }
}

export class SessionStore {
  private sessions = new Map<string, DrillSession>();

  constructor(
    private readonly maxSessions = 200,
    private readonly ttlMs = 2 * 60 * 60 * 1000,
  ) {}

  create(config: Partial<DrillConfig>): DrillSession {
    this.sweep();
    if (this.sessions.size >= this.maxSessions) throw new HttpError(503, "too_many_sessions", "session limit reached, try again later");
    let s: DrillSession;
    try {
      s = new DrillSession(config);
    } catch (e) {
      throw new HttpError(400, "bad_config", (e as Error).message);
    }
    this.sessions.set(s.id, s);
    return s;
  }

  get(id: string): DrillSession {
    const s = this.sessions.get(id);
    if (!s) throw new HttpError(404, "session_not_found", "session not found or expired");
    return s;
  }

  delete(id: string) {
    this.sessions.delete(id);
  }

  sweep(now = Date.now()) {
    for (const [id, s] of this.sessions) if (now - s.updatedAt.getTime() > this.ttlMs) this.sessions.delete(id);
  }
}

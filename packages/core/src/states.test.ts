import { describe, expect, it } from "vitest";
import {
  REQUEST_STATES,
  TRANSITIONS,
  TransitionError,
  canTransition,
  createRequestRecord,
  isStale,
  isTerminal,
  transition,
  versionState,
} from "./states.js";
import type { Decision, SettlementRequest } from "./schema.js";

const req: SettlementRequest = {
  request_id: "R-1",
  trade_id: "T-1",
  created_by: "institution_agent",
  legs: [{ dir: "pay", asset: "USDC", amount: "1", to: "MktB111" }],
  approval: { by: "market_b", bound_version: 1, bound_hash: "pol-v1", expires_at: { unit: "slot", value: 9 } },
};
const approve: Decision = {
  verdict: "APPROVE",
  reasons: [],
  enforcement: "chain_atomic",
  checked_against: { version: 1, hash: "pol-v1", read_at: { chain: "solana" } },
};
const block: Decision = { ...approve, verdict: "BLOCK", reasons: ["VERSION_MISMATCH"] };

describe("요청 상태 기계", () => {
  it("종료 상태에서는 어디로도 못 감", () => {
    for (const s of REQUEST_STATES) if (isTerminal(s)) expect(TRANSITIONS[s]).toEqual([]);
  });

  it("정상 경로 REQUESTED → APPROVED → SUBMITTED → SETTLED, history가 쌓임", () => {
    let r = createRequestRecord(req, "t0");
    r = transition(r, { to: "APPROVED", at: "t1", decision: approve });
    r = transition(r, { to: "SUBMITTED", at: "t2", tx_hash: "sigpay" });
    r = transition(r, { to: "SETTLED", at: "t3", settlement: { status: "SETTLED", tx_hash: "sigset" } });
    expect(r.state).toBe("SETTLED");
    expect(r.history.map((h) => h.state)).toEqual(["REQUESTED", "APPROVED", "SUBMITTED", "SETTLED"]);
    expect(r.history[3]!.tx_hash).toBe("sigset");
  });

  it("원본 레코드를 바꾸지 않음", () => {
    const r = createRequestRecord(req, "t0");
    transition(r, { to: "APPROVED", at: "t1", decision: approve });
    expect(r.state).toBe("REQUESTED");
    expect(r.history).toHaveLength(1);
  });

  it("허용되지 않은 전이는 오류", () => {
    const r = createRequestRecord(req, "t0");
    expect(() => transition(r, { to: "SETTLED", at: "t1" })).toThrow(TransitionError);
    expect(canTransition("SUBMITTED", "NOT_SUBMITTED")).toBe(false);
  });

  it("BLOCKED는 사유 코드가 있어야 함 (기술 실패를 차단으로 세지 않게)", () => {
    const r = createRequestRecord(req, "t0");
    expect(() => transition(r, { to: "BLOCKED", at: "t1" })).toThrow(/사유 코드/);
    expect(() => transition(r, { to: "BLOCKED", at: "t1", decision: approve })).toThrow(TransitionError);
    expect(transition(r, { to: "BLOCKED", at: "t1", decision: block }).state).toBe("BLOCKED");
  });

  it("SUBMITTED는 APPROVE 판정, SETTLED는 tx_hash, FAILED는 원인이 필요", () => {
    const r = createRequestRecord(req, "t0");
    const a = transition(r, { to: "APPROVED", at: "t1", decision: block });
    expect(() => transition(a, { to: "SUBMITTED", at: "t2" })).toThrow(/APPROVE/);
    const s = transition(transition(r, { to: "APPROVED", at: "t1", decision: approve }), { to: "SUBMITTED", at: "t2" });
    expect(() => transition(s, { to: "SETTLED", at: "t3", settlement: { status: "SETTLED" } })).toThrow(/tx_hash/);
    expect(() => transition(s, { to: "FAILED", at: "t3" })).toThrow(/원인/);
    expect(transition(s, { to: "FAILED", at: "t3", settlement: { status: "FAILED", failure: "blockhash 만료" } }).state).toBe("FAILED");
  });

  it("제출 뒤 Guard 실패는 SUBMITTED → BLOCKED", () => {
    const s = transition(transition(createRequestRecord(req, "t0"), { to: "APPROVED", at: "t1", decision: approve }), {
      to: "SUBMITTED",
      at: "t2",
    });
    expect(transition(s, { to: "BLOCKED", at: "t3", decision: block }).state).toBe("BLOCKED");
  });
});

describe("버전 상태", () => {
  it("ACTIVE라도 최신보다 낮으면 SUPERSEDED (계산값)", () => {
    expect(versionState({ version: 1, status: "ACTIVE" }, 2)).toBe("SUPERSEDED");
    expect(versionState({ version: 2, status: "ACTIVE" }, 2)).toBe("ACTIVE");
    expect(versionState({ version: 1, status: "REVOKED" }, 2)).toBe("REVOKED");
  });

  it("stale = bound_version < 현재 버전", () => {
    expect(isStale(req, { version: 2 })).toBe(true);
    expect(isStale(req, { version: 1 })).toBe(false);
  });
});

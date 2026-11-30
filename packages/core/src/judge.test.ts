import { describe, expect, it } from "vitest";
import { ClockError, classify, judge, withChainPrimary } from "./judge.js";
import { createRequestRecord, transition } from "./states.js";
import type { PolicySnapshot, SettlementRequest, VersionChange } from "./schema.js";

const req: SettlementRequest = {
  request_id: "R-1",
  trade_id: "T-1",
  created_by: "institution_agent",
  legs: [{ dir: "pay", asset: "USDC", amount: "800", to: "MktB111" }],
  approval: { by: "market_b", bound_version: 2, bound_hash: "pol-v2", expires_at: { unit: "unix", value: 100 } },
};
const snap: PolicySnapshot = {
  version_ref: { kind: "policy", version: 2, hash: "pol-v2", source: "chain", status: "ACTIVE" },
  terms: { allowed_assets: ["USDC"], counterparties: ["MktB111"], agreed_amount: "800" },
  settled: { request_ids: [] },
  read_at: { chain: "solana", slot: 10 },
};

describe("judge", () => {
  it("입력을 바꾸지 않는다 (순수 함수)", () => {
    const a = structuredClone(req);
    const b = structuredClone(snap);
    judge(a, b, { unix: 50 });
    expect(a).toEqual(req);
    expect(b).toEqual(snap);
  });

  it("시계에 expires_at 단위가 없으면 판정하지 않고 오류", () => {
    expect(() => judge(req, snap, { slot: 1 })).toThrow(ClockError);
  });

  it("잘못된 금액 형식은 조용히 통과하지 않고 오류", () => {
    const bad = structuredClone(req);
    bad.legs[0]!.amount = "8e2";
    expect(() => judge(bad, snap, { unix: 50 })).toThrow(/금액 형식/);
  });

  it("checked_against에 읽은 슬롯이 남는다", () => {
    expect(judge(req, snap, { unix: 50 }).checked_against.read_at).toEqual({ chain: "solana", slot: 10 });
  });

  it("주소는 대소문자까지 그대로 비교 (base58)", () => {
    const other = structuredClone(req);
    other.legs[0]!.to = "mktb111";
    expect(judge(other, snap, { unix: 50 }).reasons).toEqual(["COUNTERPARTY_NOT_ALLOWED"]);
  });

  it("체인 주 사유를 붙이면 BLOCK, primary_reason 설정", () => {
    const d = withChainPrimary(judge(req, snap, { unix: 50 }), "EXPIRED");
    expect(d.verdict).toBe("BLOCK");
    expect(d.primary_reason).toBe("EXPIRED");
    expect(d.reasons).toEqual(["EXPIRED"]);
  });
});

describe("classify", () => {
  const change: VersionChange = { from_version: 2, to_version: 3, at: { unit: "slot", value: 500 } };
  const settledAt = (slot: number) => {
    let r = createRequestRecord(req, "2026-12-01T00:00:00Z");
    const d = judge(req, snap, { unix: 50 });
    r = transition(r, { to: "APPROVED", at: "2026-12-01T00:00:01Z", decision: d });
    r = transition(r, { to: "SUBMITTED", at: "2026-12-01T00:00:02Z" });
    return transition(r, {
      to: "SETTLED",
      at: "2026-12-01T00:00:03Z",
      point: { unit: "slot", value: slot },
      settlement: { status: "SETTLED", tx_hash: "sig" },
    });
  };

  it("변경 전/후 정산을 슬롯으로 가른다 (같은 슬롯은 후)", () => {
    expect(classify(settledAt(499), [change])).toBe("SETTLED_BEFORE_CHANGE");
    expect(classify(settledAt(500), [change])).toBe("SETTLED_AFTER_CHANGE");
  });

  it("자기 버전을 밀어낸 변경이 없으면 UNCHANGED", () => {
    const older: VersionChange = { from_version: 1, to_version: 2, at: { unit: "slot", value: 1 } };
    expect(classify(settledAt(499), [older])).toBe("SETTLED_UNCHANGED");
  });

  it("진행 중·미제출·실패", () => {
    const r = createRequestRecord(req, "2026-12-01T00:00:00Z");
    expect(classify(r, [change])).toBe("IN_PROGRESS");
    expect(classify(transition(r, { to: "NOT_SUBMITTED", at: "x" }), [change])).toBe("NOT_SUBMITTED");
    expect(classify(transition(r, { to: "FAILED", at: "x", note: "blockhash 만료" }), [change])).toBe("FAILED");
  });

  it("ISO 시각으로 unix 변경과 비교", () => {
    const c: VersionChange = { from_version: 2, to_version: 3, at: { unit: "unix", value: Date.parse("2026-12-01T00:00:03Z") / 1000 } };
    const d = { ...judge(req, snap, { unix: 50 }), verdict: "BLOCK" as const, reasons: ["VERSION_MISMATCH" as const] };
    const r = transition(createRequestRecord(req, "2026-12-01T00:00:00Z"), { to: "BLOCKED", at: "2026-12-01T00:00:04Z", decision: d });
    expect(classify(r, [c])).toBe("BLOCKED_AFTER_CHANGE");
  });
});

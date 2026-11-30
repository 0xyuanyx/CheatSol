// 프론트용 목 데이터 생성기. 손으로 JSON을 쓰지 않고 core의 judge·transition으로 만든다.
// 그래서 목 데이터가 실제 판정 규칙과 어긋날 수 없다 (fixtures.test.ts가 최신인지 확인).
//
//   pnpm fixtures   → packages/core/fixtures/*.json 다시 씀

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { BusanResultRow, BusanResults, TradeEvent, TradeSummary, TradeView } from "../src/api.js";
import { EVIDENCE_LABELS, judge, withChainPrimary } from "../src/judge.js";
import { REASONS, type ReasonCode } from "../src/reasons.js";
import type { PolicySnapshot, RequestRecord, SettlementRequest, TradeRecord, VersionRef } from "../src/schema.js";
import { createRequestRecord, transition } from "../src/states.js";
import { toTradeSummary, toTradeView } from "../src/view.js";

const INSTITUTION = "Inst1AgentKey1111111111111111111111111111111";
const MARKET = "MktB1111111111111111111111111111111111111111";
const VAULT = "Vau1t22222222222222222222222222222222222222";
const H1 = "pol-v1-hash";
const H2 = "pol-v2-hash";
const EXPLORER = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const sig = (n: number) => `5demo${n.toString(16)}`.padEnd(64, "x");
const T0 = Date.parse("2026-12-02T01:00:00Z");
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
const SLOT0 = 350_000_000;
/** 데모 시계: 1분 = 150슬롯 */
const slot = (min: number) => SLOT0 + min * 150;

function ref(version: number, hash: string, status: VersionRef["status"] = "ACTIVE"): VersionRef {
  return { kind: "policy", version, hash, source: "chain", status };
}

function snapshot(v: VersionRef, atSlot: number, settled: string[] = []): PolicySnapshot {
  return {
    version_ref: v,
    terms: {
      allowed_assets: ["USDC"],
      counterparties: [MARKET],
      max_per_tx: v.version === 1 ? "1500" : "1000",
      daily_limit: "3000",
      receiver: VAULT,
      receive_assets: ["RWA-TBILL"],
    },
    usage: { daily_spent: "0" },
    settled: { request_ids: settled },
    read_at: { chain: "solana", slot: atSlot },
  };
}

function request(id: string, version: number, hash: string, createdMin: number): SettlementRequest {
  return {
    request_id: id,
    trade_id: "T-SOL-001",
    created_by: "institution_agent",
    legs: [
      { dir: "pay", asset: "USDC", amount: "1000", to: MARKET, display_amount: "1,000 USDC" },
      { dir: "receive", asset: "RWA-TBILL", amount: "10", to: VAULT },
    ],
    approval: { by: "market_b", bound_version: version, bound_hash: hash, expires_at: { unit: "slot", value: slot(createdMin + 30) } },
  };
}

/** 데모 한 거래: 정책 v1 → 마켓 B가 v1로 승인 → 기관이 정책을 v2로 바꿈 → 옛 승인 차단 → v2 승인으로 정산 */
export function buildDemoTrade(): TradeRecord {
  const v1 = ref(1, H1);
  const v2 = ref(2, H2);

  // 1) v1에 묶인 승인. 정책이 v2로 바뀐(10분) 뒤 12분에 제출 → Guard 인스트럭션이 VERSION_MISMATCH로 실패
  const req1 = request("R-0001", 1, H1, 3);
  let r1 = createRequestRecord(req1, iso(3), { unit: "slot", value: slot(3) });
  r1 = transition(r1, { to: "APPROVED", at: iso(3), point: { unit: "slot", value: slot(3) }, decision: judge(req1, snapshot(v1, slot(3)), { slot: slot(3) }) });
  r1 = transition(r1, { to: "SUBMITTED", at: iso(12), point: { unit: "slot", value: slot(12) }, tx_hash: sig(0xa1) });
  const d1 = withChainPrimary(judge(req1, snapshot(v2, slot(12)), { slot: slot(12) }), "VERSION_MISMATCH");
  r1 = transition(r1, { to: "BLOCKED", at: iso(12), point: { unit: "slot", value: slot(12) }, decision: d1, note: "Guard 인스트럭션 실패, 트랜잭션 전체 되돌림" });

  // 2) v2로 다시 승인받은 요청 → 정산
  const req2 = request("R-0002", 2, H2, 13);
  let r2 = createRequestRecord(req2, iso(13), { unit: "slot", value: slot(13) });
  const d2 = judge(req2, snapshot(v2, slot(13)), { slot: slot(13) });
  r2 = transition(r2, { to: "APPROVED", at: iso(13), point: { unit: "slot", value: slot(13) }, decision: d2 });
  r2 = transition(r2, { to: "SUBMITTED", at: iso(14), point: { unit: "slot", value: slot(14) }, tx_hash: sig(0xa2) });
  r2 = transition(r2, {
    to: "SETTLED",
    at: iso(14),
    point: { unit: "slot", value: slot(14) },
    settlement: { status: "SETTLED", tx_hash: sig(0xa2), amount: "1000", confirmed_by: "program", explorer_url: EXPLORER(sig(0xa2)) },
  });

  const requests: RequestRecord[] = [r1, r2];
  return {
    trade_id: "T-SOL-001",
    chain: "solana",
    title: "RWA 국채 토큰 10개 매수, 정책 변경 후 옛 승인 차단",
    parties: { institution: { name: "기관 A", address: INSTITUTION }, market: { name: "마켓 B", address: MARKET } },
    version_ref: v2,
    versions: [
      { version: 1, hash: H1, status: "ACTIVE", registered_at: iso(0), point: { unit: "slot", value: slot(0) }, tx_hash: sig(0x11), explorer_url: EXPLORER(sig(0x11)), summary: "1회 한도 1,500 USDC" },
      { version: 2, hash: H2, status: "ACTIVE", registered_at: iso(10), point: { unit: "slot", value: slot(10) }, tx_hash: sig(0x21), explorer_url: EXPLORER(sig(0x21)), summary: "1회 한도 1,000 USDC로 변경" },
    ],
    events: [{ kind: "POLICY_UPDATED", at: iso(10), version: 2, by: "institution", tx_hash: sig(0x21), detail: "1회 한도 1,500 → 1,000 USDC" }],
    requests,
  };
}

/** SSE 재생용: 모든 요청의 history를 시간순으로 */
export function buildEvents(rec: TradeRecord): TradeEvent[] {
  return rec.requests
    .flatMap((r) =>
      r.history.map((h) => {
        const e: TradeEvent = { trade_id: rec.trade_id, request_id: r.request.request_id, state: h.state, at: h.at };
        if (h.tx_hash) e.tx_hash = h.tx_hash;
        return e;
      }),
    )
    .sort((a, b) => a.at.localeCompare(b.at));
}

// ---- 결과표 (S0~S6 × P1·P2·P3) ----
// P1 = 일반 지갑(검사 없음), P2 = 멀티시그(Squads), P3 = Grant Guard.
// 지금은 화면 작업용 기대값 목이다. 실제 값은 하네스가 같은 형식으로 채운다.
// P2 결과(S1·S3 통과)는 "서명자가 내용을 다 보지 못한다"는 가정이라 하네스로 확인해야 함.

const SCENARIOS: Array<{ id: string; label: string; reason?: ReasonCode; change?: boolean }> = [
  { id: "S0", label: "정상 거래" },
  { id: "S1", label: "정책 변경 후 옛 승인으로 결제", reason: "VERSION_MISMATCH", change: true },
  { id: "S2", label: "허용 안 된 마켓", reason: "COUNTERPARTY_NOT_ALLOWED" },
  { id: "S3", label: "RWA 수령 계정 바꿔치기", reason: "RECEIVER_MISMATCH" },
  { id: "S4", label: "1회 한도 초과", reason: "OVER_LIMIT" },
  { id: "S5", label: "만료된 승인", reason: "EXPIRED" },
  { id: "S6", label: "권한 폐기 후 결제", reason: "REVOKED", change: true },
];
const PATHS = [
  { id: "P1", label: "일반 지갑" },
  { id: "P2", label: "멀티시그" },
  { id: "P3", label: "Grant Guard" },
] as const;

export function buildBusanResults(): BusanResults {
  const rows: BusanResultRow[] = [];
  for (const s of SCENARIOS) {
    for (const p of PATHS) {
      // P1은 다 통과, P2는 서명자가 내용을 못 보는 S1·S3에서 통과(가정), P3는 사유가 있으면 차단
      const blocked = !!s.reason && (p.id === "P3" || (p.id === "P2" && !["S1", "S3"].includes(s.id)));
      const outcome: BusanResultRow["outcome"] = s.change
        ? blocked ? "BLOCKED_AFTER_CHANGE" : "SETTLED_AFTER_CHANGE"
        : blocked ? "BLOCKED_UNCHANGED" : "SETTLED_UNCHANGED";
      const rowSig = `5demoSig${s.id}${p.id}`.padEnd(64, "x");
      const row: BusanResultRow = {
        scenario: s.id,
        scenario_label: s.label,
        path: p.id,
        path_label: p.label,
        outcome,
        outcome_label: EVIDENCE_LABELS[outcome],
        reasons: blocked && p.id === "P3" && s.reason ? [{ code: s.reason, label: REASONS[s.reason].label }] : [],
        moved_amount: blocked ? "0" : "1000",
        asset: "USDC",
        tx_hash: rowSig,
        explorer_url: EXPLORER(rowSig),
      };
      rows.push(row);
    }
  }
  return { generated_at: "2026-12-02T00:00:00.000Z", cluster: "devnet", rows };
}

export interface Fixtures {
  "trades.json": TradeSummary[];
  "demo.json": TradeView;
  "demo.events.json": TradeEvent[];
  "busan-results.json": BusanResults;
}

export function buildFixtures(): Fixtures {
  const trade = buildDemoTrade();
  return {
    "trades.json": [toTradeSummary(trade)],
    "demo.json": toTradeView(trade),
    "demo.events.json": buildEvents(trade),
    "busan-results.json": buildBusanResults(),
  };
}

export const FIXTURE_DIR = join(import.meta.dirname, "..", "fixtures");

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  for (const [name, data] of Object.entries(buildFixtures())) {
    writeFileSync(join(FIXTURE_DIR, name), JSON.stringify(data, null, 2) + "\n");
    console.log("wrote", name);
  }
}

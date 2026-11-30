// 판정 함수. 입출력 없는 순수 함수.
// 규칙의 원본은 test-vectors/*.json 이다. 이 구현과 Rust Guard가 같은 벡터를 통과해야 한다.

import { addAmount, cmpAmount } from "./amount.js";
import { isTerminal } from "./states.js";
import { sortReasons, type ReasonCode } from "./reasons.js";
import type {
  Clock,
  Decision,
  Enforcement,
  EvidenceClass,
  RequestRecord,
  SettlementRequest,
  PolicySnapshot,
  TimePoint,
  VersionChange,
} from "./schema.js";

const ENFORCEMENT: Enforcement = "chain_atomic";

export class ClockError extends Error {
  constructor(unit: string) {
    super(`판정 시계에 ${unit} 값이 없음 (expires_at 단위와 같아야 함)`);
    this.name = "ClockError";
  }
}

function nowIn(clock: Clock, unit: TimePoint["unit"]): number {
  const v = clock[unit];
  if (v === undefined) throw new ClockError(unit);
  return v;
}

/**
 * 요청 하나를 스냅샷에 대고 판정한다. 걸린 사유를 전부 모은다(첫 번째에서 멈추지 않음).
 * 만료는 now >= expires_at 일 때 (경계 슬롯 포함 만료).
 */
export function judge(req: SettlementRequest, snap: PolicySnapshot, now: Clock): Decision {
  const r: ReasonCode[] = [];
  const v = snap.version_ref;
  const t = snap.terms;

  // 1. 버전
  if (v.status === "REVOKED") r.push("REVOKED");
  if (req.approval.bound_version !== v.version) r.push("VERSION_MISMATCH");
  else if (req.approval.bound_hash !== v.hash) r.push("HASH_MISMATCH");

  // 2. 만료
  if (nowIn(now, req.approval.expires_at.unit) >= req.approval.expires_at.value) r.push("EXPIRED");

  // 3. 다리별 검사
  let payTotal = "0";
  for (const leg of req.legs) {
    if (leg.dir === "pay") {
      payTotal = addAmount(payTotal, leg.amount);
      if (!t.allowed_assets.includes(leg.asset)) r.push("ASSET_MISMATCH");
      if (!t.counterparties.includes(leg.to)) r.push("COUNTERPARTY_NOT_ALLOWED");
      if (t.agreed_amount !== undefined && cmpAmount(leg.amount, t.agreed_amount) !== 0) r.push("AMOUNT_MISMATCH");
      if (t.max_per_tx !== undefined && cmpAmount(leg.amount, t.max_per_tx) > 0) r.push("OVER_LIMIT");
    } else {
      if (t.receiver !== undefined && t.receiver !== leg.to) r.push("RECEIVER_MISMATCH");
      if (t.receive_assets !== undefined && !t.receive_assets.includes(leg.asset)) r.push("ASSET_MISMATCH");
    }
  }
  if (t.daily_limit !== undefined) {
    const spent = snap.usage?.daily_spent ?? "0";
    if (cmpAmount(addAmount(spent, payTotal), t.daily_limit) > 0) r.push("DAILY_LIMIT");
  }

  // 4. 중복
  if (snap.settled.request_ids.includes(req.request_id)) r.push("ALREADY_SETTLED");

  const reasons = sortReasons(r);
  return {
    verdict: reasons.length === 0 ? "APPROVE" : "BLOCK",
    reasons,
    enforcement: ENFORCEMENT,
    checked_against: { version: v.version, hash: v.hash, read_at: { ...snap.read_at } },
  };
}

/**
 * 체인이 돌려준 첫 오류를 주 사유로 붙인다. TS judge의 나머지는 보조 사유로 남는다.
 * 체인 코드가 judge 결과에 없으면 reasons에도 넣는다 (불일치는 테스트로 잡아야 할 버그).
 */
export function withChainPrimary(d: Decision, chainCode: ReasonCode): Decision {
  return {
    ...d,
    verdict: "BLOCK",
    reasons: sortReasons([...d.reasons, chainCode]),
    primary_reason: chainCode,
  };
}

// ---- 증거 분류 ----

function endPoint(rec: RequestRecord, unit: TimePoint["unit"]): number | undefined {
  const last = rec.history[rec.history.length - 1];
  if (!last) return undefined;
  if (last.point?.unit === unit) return last.point.value;
  if (unit === "unix") return Math.floor(Date.parse(last.at) / 1000);
  return undefined;
}

/**
 * 종료 상태 × (종료 시각이 "요청의 버전을 밀어낸 변경" 전인지 후인지).
 * 그런 변경이 없으면 *_UNCHANGED (예: v2 정책에 묶인 요청이 v2로 정산).
 * 변경 시각과 같은 시각에 끝나면 "후"로 본다.
 */
export function classify(rec: RequestRecord, changes: VersionChange[]): EvidenceClass {
  const s = rec.state;
  if (!isTerminal(s)) return "IN_PROGRESS";
  if (s === "NOT_SUBMITTED") return "NOT_SUBMITTED";
  if (s === "FAILED") return "FAILED";

  const bound = rec.request.approval.bound_version;
  const change = changes
    .filter((c) => c.to_version > bound)
    .sort((a, b) => a.at.value - b.at.value)[0];
  if (!change) return s === "SETTLED" ? "SETTLED_UNCHANGED" : "BLOCKED_UNCHANGED";

  const end = endPoint(rec, change.at.unit);
  if (end === undefined) {
    throw new ClockError(`history.point(${change.at.unit})`);
  }
  const after = end >= change.at.value;
  if (s === "SETTLED") return after ? "SETTLED_AFTER_CHANGE" : "SETTLED_BEFORE_CHANGE";
  return after ? "BLOCKED_AFTER_CHANGE" : "BLOCKED_BEFORE_CHANGE";
}

export const EVIDENCE_LABELS: Record<EvidenceClass, string> = {
  SETTLED_BEFORE_CHANGE: "변경 전 정산",
  SETTLED_AFTER_CHANGE: "변경 후 정산",
  BLOCKED_BEFORE_CHANGE: "변경 전 차단",
  BLOCKED_AFTER_CHANGE: "변경 후 차단",
  SETTLED_UNCHANGED: "정산",
  BLOCKED_UNCHANGED: "차단",
  NOT_SUBMITTED: "미제출",
  FAILED: "기술 실패",
  IN_PROGRESS: "진행 중",
};

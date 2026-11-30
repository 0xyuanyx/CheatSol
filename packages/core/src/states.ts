// 요청 상태 기계와 버전 상태.
// CHANGED는 상태가 아니다: isStale()로 계산한다.

import type {
  Decision,
  HistoryEntry,
  RequestRecord,
  Settlement,
  SettlementRequest,
  StoredVersionStatus,
  TimePoint,
  VersionRef,
  VersionState,
} from "./schema.js";

export const REQUEST_STATES = [
  "REQUESTED",
  "APPROVED",
  "SUBMITTED",
  "SETTLED",
  "BLOCKED",
  "FAILED",
  "NOT_SUBMITTED",
] as const;
export type RequestState = (typeof REQUEST_STATES)[number];

export const TERMINAL_STATES: readonly RequestState[] = ["SETTLED", "BLOCKED", "FAILED", "NOT_SUBMITTED"];

/**
 * 허용 전이표.
 * - SUBMITTED → BLOCKED: 트랜잭션을 낸 뒤 Guard 인스트럭션이 실패하면 차단(chain_atomic).
 * - REQUESTED·APPROVED → BLOCKED: 제출 전에 판정해서 걸리면 내지 않고 차단.
 * - SUBMITTED → NOT_SUBMITTED는 없음: 이미 낸 것은 SETTLED/FAILED/BLOCKED로 끝난다.
 */
export const TRANSITIONS: Record<RequestState, readonly RequestState[]> = {
  REQUESTED: ["APPROVED", "BLOCKED", "FAILED", "NOT_SUBMITTED"],
  APPROVED: ["SUBMITTED", "BLOCKED", "FAILED", "NOT_SUBMITTED"],
  SUBMITTED: ["SETTLED", "BLOCKED", "FAILED"],
  SETTLED: [],
  BLOCKED: [],
  FAILED: [],
  NOT_SUBMITTED: [],
};

export function isTerminal(s: RequestState): boolean {
  return TERMINAL_STATES.includes(s);
}

export function canTransition(from: RequestState, to: RequestState): boolean {
  return TRANSITIONS[from].includes(to);
}

export class TransitionError extends Error {
  constructor(
    readonly from: RequestState,
    readonly to: RequestState,
    message: string,
  ) {
    super(`${from} → ${to}: ${message}`);
    this.name = "TransitionError";
  }
}

export interface TransitionInput {
  to: RequestState;
  at: string;
  point?: TimePoint;
  decision?: Decision;
  settlement?: Settlement;
  tx_hash?: string;
  note?: string;
}

export function createRequestRecord(
  request: SettlementRequest,
  at: string,
  point?: TimePoint,
): RequestRecord {
  const entry: HistoryEntry = { state: "REQUESTED", at };
  if (point) entry.point = point;
  return { request, state: "REQUESTED", history: [entry] };
}

/**
 * 전이 하나를 적용한 새 레코드를 돌려준다 (원본은 안 바꿈).
 * 들어가는 상태별 필수 조건:
 * - BLOCKED: decision.verdict = BLOCK, reasons 1개 이상 (기술 실패는 FAILED로)
 * - SUBMITTED: decision.verdict = APPROVE
 * - SETTLED: settlement.status = SETTLED, tx_hash 있음
 * - FAILED: settlement.failure 또는 note로 원인
 */
export function transition(rec: RequestRecord, input: TransitionInput): RequestRecord {
  const { to } = input;
  const from = rec.state;
  if (!canTransition(from, to)) {
    throw new TransitionError(from, to, "허용되지 않은 전이");
  }
  const decision = input.decision ?? rec.decision;
  const settlement = input.settlement ?? rec.settlement;

  if (to === "BLOCKED") {
    if (!decision || decision.verdict !== "BLOCK" || decision.reasons.length === 0) {
      throw new TransitionError(from, to, "BLOCKED에는 사유 코드가 있는 BLOCK 판정이 필요함");
    }
  }
  if (to === "SUBMITTED" && decision?.verdict !== "APPROVE") {
    throw new TransitionError(from, to, "SUBMITTED에는 APPROVE 판정이 필요함");
  }
  if (to === "SETTLED" && (settlement?.status !== "SETTLED" || !settlement.tx_hash)) {
    throw new TransitionError(from, to, "SETTLED에는 tx_hash가 있는 정산 결과가 필요함");
  }
  if (to === "FAILED" && !settlement?.failure && !input.note) {
    throw new TransitionError(from, to, "FAILED에는 원인(settlement.failure 또는 note)이 필요함");
  }

  const entry: HistoryEntry = { state: to, at: input.at };
  if (input.point) entry.point = input.point;
  const tx = input.tx_hash ?? (to === "SETTLED" ? settlement?.tx_hash : undefined);
  if (tx) entry.tx_hash = tx;
  if (input.note) entry.note = input.note;

  const next: RequestRecord = { ...rec, state: to, history: [...rec.history, entry] };
  if (decision) next.decision = decision;
  if (settlement) next.settlement = settlement;
  return next;
}

/** 버전 상태 계산. 저장된 상태가 ACTIVE여도 현재보다 낮으면 SUPERSEDED. */
export function versionState(v: { version: number; status: StoredVersionStatus }, latest: number): VersionState {
  if (v.status === "ACTIVE" && v.version < latest) return "SUPERSEDED";
  return v.status;
}

/** "변경됨" 배지: 요청이 묶인 버전이 현재 버전보다 낮음 */
export function isStale(req: SettlementRequest, current: Pick<VersionRef, "version">): boolean {
  return req.approval.bound_version < current.version;
}

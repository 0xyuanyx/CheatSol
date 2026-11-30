// 공통 데이터 형식. 체인 SDK를 import하지 않는다.
// 이 파일은 프론트가 타입만 import해서 본다. 로직을 넣지 않는다.

import type { ReasonCode } from "./reasons.js";
import type { RequestState } from "./states.js";

export type Chain = "solana";

/** 체인 위 시각. 판정은 slot, 화면 시각 비교는 unix(초). */
export type TimeUnit = "slot" | "unix";
export interface TimePoint {
  unit: TimeUnit;
  value: number;
}

/** 판정 시점의 시계. 판정에 쓰는 단위만 채우면 된다. */
export interface Clock {
  slot?: number;
  unix?: number;
}

/** 금액은 항상 10진 문자열 ("800", "0.5"). 소수 오차를 피하려고 number를 쓰지 않는다. */
export type Amount = string;

/**
 * 정책 버전 상태(저장값). SUPERSEDED는 저장하지 않고 versionState()로 계산한다.
 * Grant 계정: 현재 정책→ACTIVE, 폐기 플래그→REVOKED.
 */
export type StoredVersionStatus = "ACTIVE" | "REVOKED";
export type VersionState = StoredVersionStatus | "SUPERSEDED";

export interface VersionRef {
  /** 위임 정책 (Grant 계정) */
  kind: "policy";
  version: number;
  /** 정책 원문 해시. 원문은 오프체인. */
  hash: string;
  source: "chain";
  status: StoredVersionStatus;
}

/** 돈·자산이 움직이는 다리. 대금을 보내는 pay와 RWA를 받는 receive를 한 트랜잭션에 묶는다. */
export interface Leg {
  dir: "pay" | "receive";
  asset: string;
  amount: Amount;
  /** pay: 수취인(마켓 B), receive: 자산을 받는 계정(기관 금고) */
  to: string;
  /** 화면 표시용 금액. 판정에 쓰지 않는다. */
  display_amount?: string;
}

export interface Approval {
  /** 마켓 B 일부 서명 */
  by: "market_b";
  bound_version: number;
  bound_hash: string;
  expires_at: TimePoint;
}

/** 결제 요청. 만들어진 뒤 바뀌지 않는다. */
export interface SettlementRequest {
  request_id: string;
  trade_id: string;
  created_by: string;
  legs: Leg[];
  approval: Approval;
}

/** 정산 트랜잭션 안에서 Guard 인스트럭션이 검사한다 (실패하면 트랜잭션 전체가 되돌려짐). */
export type Enforcement = "chain_atomic";

export interface ReadAt {
  chain: Chain;
  slot?: number;
}

export interface Decision {
  verdict: "APPROVE" | "BLOCK";
  /** 걸린 사유 전부, REASON_CODES 순서로 정렬. APPROVE면 빈 배열. */
  reasons: ReasonCode[];
  enforcement: Enforcement;
  checked_against: { version: number; hash: string; read_at: ReadAt };
  /** 체인이 돌려준 첫 오류(주 사유). TS judge의 reasons는 보조 사유가 된다. */
  primary_reason?: ReasonCode;
}

/** 정책 조건. 비어 있는 항목은 검사하지 않는다. */
export interface Terms {
  allowed_assets: string[];
  /** 허용 마켓 */
  counterparties: string[];
  /** 합의 금액 (있으면 지급 금액과 정확히 같아야 함) */
  agreed_amount?: Amount;
  /** 1건 한도 */
  max_per_tx?: Amount;
  /** 하루 한도. 이미 쓴 금액은 snapshot.usage.daily_spent */
  daily_limit?: Amount;
  /** RWA를 받아야 하는 계정 (기관 금고) */
  receiver?: string;
  /** receive 다리 허용 자산 (RWA 민트) */
  receive_assets?: string[];
}

/** loadSnapshot이 Grant 계정에서 만든다. judge는 이것만 본다. */
export interface PolicySnapshot {
  version_ref: VersionRef;
  terms: Terms;
  usage?: { daily_spent: Amount };
  settled: { request_ids: string[] };
  read_at: ReadAt;
}

export interface Settlement {
  status: "PENDING" | "SETTLED" | "FAILED";
  tx_hash?: string;
  amount?: Amount;
  order_id?: string;
  confirmed_by?: "program";
  /** 탐색기 링크. 프론트는 RPC를 부르지 않고 이 URL만 쓴다. */
  explorer_url?: string;
  failure?: string;
}

export interface HistoryEntry {
  state: RequestState;
  /** ISO 8601 */
  at: string;
  /** 체인 시각 (있으면 classify가 이걸 씀) */
  point?: TimePoint;
  tx_hash?: string;
  note?: string;
}

/** 요청 하나의 기록. request는 불변, 나머지는 전이 때마다 갱신. */
export interface RequestRecord {
  request: SettlementRequest;
  state: RequestState;
  decision?: Decision;
  settlement?: Settlement;
  history: HistoryEntry[];
}

export interface VersionInfo {
  version: number;
  hash: string;
  status: StoredVersionStatus;
  registered_at: string;
  point?: TimePoint;
  tx_hash?: string;
  explorer_url?: string;
  /** 사람이 읽는 요약 ("1회 한도 1,500 → 1,000 USDC") */
  summary?: string;
}

export interface VersionChange {
  from_version: number;
  to_version: number;
  at: TimePoint;
}

/** ReasonCode가 아닌 증거 사건 (체인 정책 차단이 아닌 것) */
export type EvidenceEventKind = "POLICY_UPDATED" | "POLICY_REVOKED" | "SETTLEMENT_MISMATCH" | "DUPLICATE_REQUEST";

export interface EvidenceEvent {
  kind: EvidenceEventKind;
  at: string;
  version?: number;
  request_id?: string;
  by?: string;
  tx_hash?: string;
  detail?: string;
}

export interface Party {
  /** 화면 이름 */
  name: string;
  address: string;
}

/** 거래 한 건 = 레코드 하나. 한 거래에 요청이 여러 개 생길 수 있다 (옛 승인 차단 → 새 승인 정산). */
export interface TradeRecord {
  trade_id: string;
  chain: Chain;
  title?: string;
  /** institution = 권한을 위임한 기관, market = 거래 상대 마켓 */
  parties: { institution: Party; market: Party };
  /** 현재 정책 버전 */
  version_ref: VersionRef;
  versions: VersionInfo[];
  requests: RequestRecord[];
  events: EvidenceEvent[];
}

/** 증거 분류: 종료 상태 × (정책 변경 전/후). */
export type EvidenceClass =
  | "SETTLED_BEFORE_CHANGE"
  | "SETTLED_AFTER_CHANGE"
  | "BLOCKED_BEFORE_CHANGE"
  | "BLOCKED_AFTER_CHANGE"
  | "SETTLED_UNCHANGED"
  | "BLOCKED_UNCHANGED"
  | "NOT_SUBMITTED"
  | "FAILED"
  | "IN_PROGRESS";

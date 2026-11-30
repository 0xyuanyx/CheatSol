// 프론트와 백엔드의 경계. 타입만 둔다.
// 프론트는 판정·상태 계산을 하지 않는다: 화면에 필요한 계산값(stale, 증거 분류, 문구)은 여기 View에 다 들어 있다.
//
//   GET  /trades              → TradeSummary[]
//   GET  /trades/:id          → TradeView
//   GET  /trades/:id/events   → SSE, data: TradeEvent (JSON)
//   GET  /busan/results       → BusanResults

import type { ReasonCode } from "./reasons.js";
import type { RequestState } from "./states.js";
import type { Chain, EvidenceClass, RequestRecord, TradeRecord, VersionInfo, VersionState } from "./schema.js";

export type { ReasonCode, RequestState };
export type * from "./schema.js";

export interface TradeSummary {
  trade_id: string;
  chain: Chain;
  title?: string;
  current_version: number;
  /** 가장 최근 요청의 상태 */
  latest_state: RequestState | null;
  request_count: number;
  settled: boolean;
  updated_at: string;
}

export interface ReasonView {
  code: ReasonCode;
  label: string;
}

export interface RequestView extends RequestRecord {
  /** 정산 tx. settlement.tx_hash와 같음 */
  settle_tx?: string;
  /** "변경됨" 배지 */
  stale: boolean;
  evidence_class: EvidenceClass;
  evidence_label: string;
  reason_labels: ReasonView[];
  state_label: string;
}

export interface VersionView extends VersionInfo {
  /** SUPERSEDED가 계산돼 들어감 */
  state: VersionState;
  state_label: string;
}

export interface TradeView extends Omit<TradeRecord, "requests" | "versions"> {
  versions: VersionView[];
  requests: RequestView[];
}

/** SSE 한 건 */
export interface TradeEvent {
  trade_id: string;
  request_id: string;
  state: RequestState;
  at: string;
  tx_hash?: string;
}

export type BusanPath = "P1" | "P2" | "P3";

export interface BusanResultRow {
  scenario: string; // S0~S6
  scenario_label: string;
  path: BusanPath;
  path_label: string;
  outcome: EvidenceClass;
  outcome_label: string;
  reasons: ReasonView[];
  /** 실제로 움직인 금액 (차단이면 "0") */
  moved_amount: string;
  asset: string;
  tx_hash?: string;
  explorer_url?: string;
}

export interface BusanResults {
  generated_at: string;
  cluster: "devnet" | "mainnet-beta" | "localnet";
  rows: BusanResultRow[];
}

export interface ApiError {
  error: { code: string; message: string };
}

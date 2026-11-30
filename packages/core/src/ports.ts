// 체인 코드가 붙을 자리 (타입만). 구현은 chains/solana 아래에 둔다.
// 이 파일도 체인 SDK를 import하지 않는다.

import type { Chain, Clock, PolicySnapshot, SettlementRequest, TimePoint, TradeRecord } from "./schema.js";

/** 체인(Grant 계정)에서 판정 입력을 읽는다. */
export interface SnapshotLoader {
  readonly chain: Chain;
  loadSnapshot(tradeId: string, req: SettlementRequest): Promise<PolicySnapshot>;
  now(): Promise<Clock>;
}

export interface TxResult {
  tx_hash: string;
  point: TimePoint;
  explorer_url?: string;
}

/** API 서버가 쓰는 저장소. 처음엔 메모리, 나중에 DB. */
export interface TradeStore {
  list(): Promise<TradeRecord[]>;
  get(tradeId: string): Promise<TradeRecord | undefined>;
  put(rec: TradeRecord): Promise<void>;
}

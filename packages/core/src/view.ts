// TradeRecord → API 응답(View). 백엔드가 호출하고, 프론트는 결과만 본다.

import type { RequestView, TradeSummary, TradeView, VersionView } from "./api.js";
import { classify, EVIDENCE_LABELS } from "./judge.js";
import { REASONS } from "./reasons.js";
import type { RequestRecord, TradeRecord, VersionChange, VersionState } from "./schema.js";
import { isStale, versionState, type RequestState } from "./states.js";

export const STATE_LABELS: Record<RequestState, string> = {
  REQUESTED: "요청됨",
  APPROVED: "승인됨",
  SUBMITTED: "지급 중",
  SETTLED: "정산 완료",
  BLOCKED: "차단",
  FAILED: "실패",
  NOT_SUBMITTED: "미제출",
};

export const VERSION_STATE_LABELS: Record<VersionState, string> = {
  ACTIVE: "유효",
  SUPERSEDED: "변경됨",
  REVOKED: "폐기됨",
};

/** versions 목록에서 버전 변경 시점을 뽑는다 (point가 있는 버전만). */
export function versionChanges(rec: TradeRecord): VersionChange[] {
  const vs = [...rec.versions].sort((a, b) => a.version - b.version);
  const out: VersionChange[] = [];
  for (let i = 1; i < vs.length; i++) {
    const cur = vs[i]!;
    if (cur.point) out.push({ from_version: vs[i - 1]!.version, to_version: cur.version, at: cur.point });
  }
  return out;
}

export function toRequestView(r: RequestRecord, trade: TradeRecord, changes: VersionChange[]): RequestView {
  const ec = classify(r, changes);
  return {
    ...r,
    stale: isStale(r.request, trade.version_ref),
    evidence_class: ec,
    evidence_label: EVIDENCE_LABELS[ec],
    reason_labels: (r.decision?.reasons ?? []).map((code) => ({ code, label: REASONS[code].label })),
    state_label: STATE_LABELS[r.state],
    ...(r.settlement?.status === "SETTLED" && r.settlement.tx_hash ? { settle_tx: r.settlement.tx_hash } : {}),
  };
}

export function toTradeView(rec: TradeRecord): TradeView {
  const changes = versionChanges(rec);
  const latest = rec.version_ref.version;
  const versions: VersionView[] = rec.versions.map((v) => {
    const state = versionState(v, latest);
    return { ...v, state, state_label: VERSION_STATE_LABELS[state] };
  });
  return { ...rec, versions, requests: rec.requests.map((r) => toRequestView(r, rec, changes)) };
}

export function toTradeSummary(rec: TradeRecord): TradeSummary {
  const last = rec.requests[rec.requests.length - 1];
  const times = rec.requests.flatMap((r) => r.history.map((h) => h.at));
  const s: TradeSummary = {
    trade_id: rec.trade_id,
    chain: rec.chain,
    current_version: rec.version_ref.version,
    latest_state: last?.state ?? null,
    request_count: rec.requests.length,
    settled: rec.requests.some((r) => r.state === "SETTLED"),
    updated_at: times.sort().at(-1) ?? rec.versions.map((v) => v.registered_at).sort().at(-1) ?? "",
  };
  if (rec.title) s.title = rec.title;
  return s;
}

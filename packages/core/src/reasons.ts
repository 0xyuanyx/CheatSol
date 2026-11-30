// 사유 코드. Rust Guard의 오류 enum 이름과 1:1로 맞춘다.
// 순서가 곧 정렬 순서다: judge()의 reasons는 이 순서로 나온다. 새 코드는 맨 뒤에만 추가한다.

export const REASON_CODES = [
  "VERSION_MISMATCH",
  "HASH_MISMATCH",
  "REVOKED",
  "EXPIRED",
  "COUNTERPARTY_NOT_ALLOWED",
  "ASSET_MISMATCH",
  "AMOUNT_MISMATCH",
  "OVER_LIMIT",
  "DAILY_LIMIT",
  "RECEIVER_MISMATCH",
  "ALREADY_SETTLED",
] as const;

export type ReasonCode = (typeof REASON_CODES)[number];

export interface ReasonInfo {
  /** 화면 문구. 프론트는 이걸 그대로 출력한다. */
  label: string;
  /** 한 줄 설명 */
  detail: string;
}

export const REASONS: Record<ReasonCode, ReasonInfo> = {
  VERSION_MISMATCH: {
    label: "정책 버전 불일치",
    detail: "요청이 묶인 버전이 현재 버전이 아님",
  },
  HASH_MISMATCH: {
    label: "정책 내용 불일치",
    detail: "버전 번호는 같지만 원문 해시가 다름",
  },
  REVOKED: { label: "권한 폐기됨", detail: "정책(위임)이 폐기됨" },
  EXPIRED: { label: "승인 만료", detail: "승인 유효 시각(슬롯·시간)이 지남" },
  COUNTERPARTY_NOT_ALLOWED: {
    label: "허용되지 않은 상대방",
    detail: "허용 마켓이 아님",
  },
  ASSET_MISMATCH: { label: "자산 불일치", detail: "허용되지 않은 토큰·자산" },
  AMOUNT_MISMATCH: {
    label: "금액 불일치",
    detail: "지급 금액이 합의 금액과 다름",
  },
  OVER_LIMIT: { label: "1회 한도 초과", detail: "1건 최대 금액을 넘음" },
  DAILY_LIMIT: { label: "일일 한도 초과", detail: "오늘 쓴 금액과 합치면 하루 한도를 넘음" },
  RECEIVER_MISMATCH: {
    label: "수령 계정 불일치",
    detail: "RWA를 받는 계정이 기관 금고가 아님",
  },
  ALREADY_SETTLED: { label: "이미 정산됨", detail: "같은 거래·요청이 이미 정산 완료" },
};

const ORDER = new Map<string, number>(REASON_CODES.map((c, i) => [c, i]));

export function isReasonCode(x: unknown): x is ReasonCode {
  return typeof x === "string" && ORDER.has(x);
}

/** 중복 제거 후 REASON_CODES 순서로 정렬 */
export function sortReasons(codes: Iterable<ReasonCode>): ReasonCode[] {
  return [...new Set(codes)].sort((a, b) => ORDER.get(a)! - ORDER.get(b)!);
}

export function reasonLabel(code: ReasonCode): string {
  return REASONS[code].label;
}

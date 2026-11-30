# @cheatsol/core

데이터 형식·상태 기계·판정 함수. 체인 SDK를 import하지 않는다. 체인 SDK가 필요해지면 그 코드는 `chains/solana` 아래로 간다.

| 파일 | 내용 |
|---|---|
| `src/schema.ts` | `TradeRecord`, `RequestRecord`, `SettlementRequest`, `Leg`, `VersionRef`, `Decision`, `PolicySnapshot` 등 |
| `src/states.ts` | 요청 상태 기계(전이표·`transition`), 정책 버전 상태(`versionState`), `isStale` |
| `src/reasons.ts` | `ReasonCode` 11개와 한글 화면 문구 |
| `src/judge.ts` | `judge()`(순수 함수), `classify()`(증거 분류), `withChainPrimary()` |
| `src/amount.ts` | 10진 문자열 금액 비교·덧셈 |
| `src/api.ts` | 프론트 경계: API 응답 타입 (타입만) |
| `src/view.ts` | `TradeRecord` → API 응답(`TradeView`, `TradeSummary`) |
| `src/ports.ts` | 체인 코드가 붙을 인터페이스: `SnapshotLoader`, `TradeStore` |
| `test-vectors/*.json` | 판정 규칙의 원본. TS judge와 Rust Guard가 같은 파일을 통과해야 함 |
| `fixtures/*.json` | 프론트용 목 데이터 (생성기: `scripts/build-fixtures.ts`) |

## 데이터 모양

- **한 거래 = 레코드 하나, 요청은 `requests[]`.** 정책이 바뀌면 한 거래에 옛 승인 요청(차단)과 새 승인 요청(정산)이 같이 남는다. 요청별 `state`·`decision`·`settlement`·`history`는 `RequestRecord`에 있다.
- **다리 두 개.** 대금을 보내는 `pay`와 RWA를 받는 `receive`를 한 요청에 묶는다. 둘 중 하나라도 정책과 맞지 않으면 차단.
- **`approval.bound_hash`.** 요청이 묶인 정책 원문 해시. 버전 번호가 같아도 해시가 다르면 `HASH_MISMATCH`.
- **`VersionRef.status`.** `ACTIVE`·`REVOKED`만 저장한다. `SUPERSEDED`는 계산한다.

## 상태

```
REQUESTED → APPROVED → SUBMITTED → SETTLED
    │           │           ├→ BLOCKED   (제출 뒤 Guard 인스트럭션 실패, 트랜잭션 전체 되돌림)
    │           │           └→ FAILED
    │           ├→ BLOCKED · FAILED · NOT_SUBMITTED
    └→ BLOCKED · FAILED · NOT_SUBMITTED
```

`transition()`이 강제하는 것: BLOCKED에는 사유 코드가 있는 BLOCK 판정, SUBMITTED에는 APPROVE 판정, SETTLED에는 tx_hash, FAILED에는 원인. 기술 실패가 "차단" 건수에 섞이지 않게 하려는 것.

## 판정 규칙 (`judge`)

모든 사유를 모으고 `REASON_CODES` 순서로 정렬한다.

| 검사 | 사유 |
|---|---|
| 정책 상태 REVOKED | `REVOKED` |
| `bound_version ≠ 현재 버전` (같으면 해시 비교) | `VERSION_MISMATCH` (또는 `HASH_MISMATCH`) |
| `now ≥ expires_at` (같은 단위, 경계 포함 만료) | `EXPIRED` |
| pay 다리: 자산·허용 마켓·합의 금액·1건 한도 | `ASSET_MISMATCH`, `COUNTERPARTY_NOT_ALLOWED`, `AMOUNT_MISMATCH`, `OVER_LIMIT` |
| 오늘 쓴 금액 + pay 합계 > 하루 한도 | `DAILY_LIMIT` |
| receive 다리: 수령 계정·자산 | `RECEIVER_MISMATCH`, `ASSET_MISMATCH` |
| 같은 request_id가 이미 정산됨 | `ALREADY_SETTLED` |

주소와 해시는 그대로(대소문자 구분) 비교한다. 금액 형식이 틀리거나 시계에 만료 단위 값이 없으면 판정하지 않고 오류를 던진다.

## 테스트 벡터 형식 (Rust Guard용)

```jsonc
{
  "id": "bs-002-stale-policy",          // = 파일 이름
  "description": "...",
  "applies_to": ["solana"],
  "request":  { /* SettlementRequest */ },
  "snapshot": { /* PolicySnapshot */ },
  "now": { "slot": 350000100 },
  "expect": {
    "verdict": "BLOCK",
    "reasons": ["VERSION_MISMATCH"],     // 전부, REASON_CODES 순서
    "first": "VERSION_MISMATCH",          // 첫 오류만 내는 구현이 내야 할 코드 = reasons[0]
    "enforcement": "chain_atomic"
  }
}
```

Rust Guard는 오류 enum 이름을 `ReasonCode`와 같게 하고, 검사 순서를 `REASON_CODES` 순서로 두면 `expect.first`와 맞는다. 금액은 문자열이므로 Rust 쪽에서 토큰 소수 자리로 바꿔 비교한다.

현재 벡터 10개 (`bs-*`).

## 프론트 경계

프론트는 `@cheatsol/core/api`의 타입만 import하고, 판정·상태 계산은 하지 않는다.

| 메서드 | 경로 | 응답 타입 | 목 데이터 |
|---|---|---|---|
| GET | `/trades` | `TradeSummary[]` | `fixtures/trades.json` |
| GET | `/trades/:id` | `TradeView` | `fixtures/demo.json` |
| GET | `/trades/:id/events` | SSE, `data:` = `TradeEvent` | `fixtures/demo.events.json` (시간순 재생) |
| GET | `/busan/results` | `BusanResults` | `fixtures/busan-results.json` |

`TradeView`의 각 요청에는 화면용 계산값이 들어 있다: `stale`("변경됨" 배지), `evidence_class`·`evidence_label`, `reason_labels`(한글 문구), `state_label`. 버전에는 계산된 `state`(`SUPERSEDED` 포함)와 `state_label`.

목 데이터의 거래 내용(RWA 국채 토큰 10개, 1회 한도 1,500→1,000 USDC), 주소, 서명, 결과표 값은 **화면 작업용 가짜 값**이다. 실제 값은 API·하네스가 같은 형식으로 채운다.

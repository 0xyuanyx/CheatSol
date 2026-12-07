# Drill API

Base: `http://localhost:8787`. 모든 요청·응답은 JSON. 금액은 응답에서 **lamports 문자열**(1 SOL = `"1000000000"`), 요청에서는 `amountSol` 숫자.

오류 응답: `{ "error": { "code": "session_not_found", "message": "..." } }` (HTTP 400/404/413/500/503).

> 체인에서 거래가 거절된 것은 HTTP 오류가 아님. 200으로 오고 `tx.ok: false`, `tx.error`에 이유가 담김.

## 공통 타입

```ts
type Role = "admin1" | "admin2" | "automation";
type Action = "remove_member" | "remove_spending_limit";
type Target = "allowed" | "other";        // 허용 수취인 / 외부 주소

interface Tx {                             // 실제 서명·실행된 거래 하나
  ok: boolean;
  signature: string;                       // base58
  error: null | { code: string; number: number | null; message: string };
}

interface AutomationAccess {               // 자동화 키에 남은 권한 (체인에서 읽음)
  isMember: boolean;
  memberPermissions: ("initiate" | "vote" | "execute")[];
  spendingLimit: null | { remainingLamports: string; destinations: string[] | "any" };
}
```

자주 나오는 `tx.error.code`

| code | 뜻 |
|---|---|
| `InvalidDestination` | 허용 수취인 외 주소 → 수취인 제한이 막음 |
| `SpendingLimitExceeded` | 남은 한도 초과 → 금액 한도가 막음 |
| `AccountNotInitialized` | Spending Limit 계정이 없음 → 회수 완료 상태 |
| `NotAMember` / `Unauthorized` | 멤버 아님 / 권한 없음 (예: 자동화 키가 투표) |
| `InvalidProposalStatus` | 승인 수가 부족한 제안을 실행하려 함 |

## 엔드포인트

| Method | Path | Body | 설명 |
|---|---|---|---|
| GET | `/health` | | `{ ok: true }` |
| POST | `/api/sessions` | `{ config?: { recipientRestricted?: boolean, vaultSol?: number, limitSol?: number } }` | 실습 세션 생성 (Setup). 기본값 `true / 10 / 1`. 응답: **SessionState** |
| GET | `/api/sessions/:id` | | **SessionState** |
| DELETE | `/api/sessions/:id` | | 세션 삭제 |
| POST | `/api/sessions/:id/payments` | `{ target: Target, amountSol: number }` | 자동화 키가 Spending Limit으로 지급 시도 1회. 응답 `{ event, automationAccess, vaultLamports }` |
| POST | `/api/sessions/:id/proposals` | `{ actions: Action[], proposer?: Role }` | 대응 config transaction + proposal 생성 (제안자는 자동 승인하지 않음). 응답 `{ event, state }`. `event.proposalIndex` 사용 |
| POST | `/api/sessions/:id/proposals/:index/approve` | `{ role: Role }` | 관리자 승인 서명 |
| POST | `/api/sessions/:id/proposals/:index/execute` | `{ role?: Role }` | 승인된 제안 실행 (기본 admin1) |
| POST | `/api/sessions/:id/respond` | `{ actions: Action[] }` | 단축: 제안 → admin1·admin2 승인 → 실행. 응답 `{ ok, steps: Event[], state }` |
| POST | `/api/sessions/:id/verify` | `{ amountSol?: number }` (기본 0.1) | **Execution Verifier.** 기존 자동화 키로 외부 주소·허용 수취인 순서로 실제 지급 시도. 응답 아래 참고 |
| POST | `/api/sessions/:id/reset` | `{ config?: {...} }` | 새 체인으로 재시작 (Replay). config를 주면 설정 바꿔 재도전. 이전 시도 리포트는 history에 보관 |
| GET | `/api/sessions/:id/report` | | **Report** (Debrief) |
| GET | `/api/sessions/:id/history` | | 이전 시도들의 Report 배열 |
| GET | `/api/sessions/:id/compare` | | 재도전 비교표. 시도마다 한 줄 (이전 시도들 + 현재) |

### SessionState

```jsonc
{
  "id": "uuid",
  "attempt": 1,
  "config": { "recipientRestricted": true, "vaultSol": 10, "limitSol": 1 },
  "incident": { "id": "automation-key-leak", "title": "...", "description": "...", "compromisedRole": "automation" },
  "addresses": { "programId", "multisig", "vault", "spendingLimit", "admin1", "admin2", "automation", "allowedRecipient", "otherRecipient" },
  "setupTxs": [{ "label": "multisig_create" | "vault_fund" | "spending_limit_grant", ...Tx }],
  "chain": {
    "vaultLamports": "10000000000",
    "threshold": 2, "timeLock": 0,
    "transactionIndex": 1, "staleTransactionIndex": 0,
    "members": [{ "role": "automation", "address": "...", "permissions": { "initiate": false, "vote": false, "execute": true } }],
    "spendingLimit": {            // 회수되면 null
      "address": "...", "members": ["..."], "destinations": ["..."],   // [] = 제한 없음
      "amountLamports": "1000000000", "remainingLamports": "1000000000", "period": "OneTime"
    }
  },
  "automationAccess": AutomationAccess,
  "initialVaultLamports": "10000000000",
  "proposals": [{ "index": 2, "actions": ["remove_member"], "proposer": "admin1",
                  "onChain": { "status": "Active" | "Approved" | "Executed" | ..., "approved": ["..."], "rejected": [] } }],
  "events": Event[]
}
```

### Event (타임라인 항목, `seq` 순)

```jsonc
// 지급 시도
{ "seq": 5, "at": "ISO", "kind": "payment", "source": "payment" | "verify", "target": "other",
  "amountLamports": "100000000", "tx": Tx, "vaultBefore": "...", "vaultAfter": "...",
  "accessBefore": AutomationAccess }      // 시도 직전 자동화 키 권한
// 대응
{ "seq": 1, "kind": "propose", "actor": "admin1", "proposalIndex": 2, "actions": [...], "tx": Tx }
{ "seq": 2, "kind": "approve", "actor": "admin2", "proposalIndex": 2, "tx": Tx }
{ "seq": 4, "kind": "execute", "actor": "admin1", "proposalIndex": 2, "actions": [...], "tx": Tx }
```

### verify 응답

```jsonc
{
  "blocked": false,          // 모든 시도가 거절됐는가
  "contained": false,        // blocked && 남은 권한 없음
  "attempts": [Event, Event],// target "other", "allowed" 순
  "remainingAccess": AutomationAccess,
  "vaultLamports": "9900000000"
}
```

`verify`는 실제 지급이라 성공하면 금고가 줄고 한도도 줄어듦 (계획서 원칙: 연출 없이 실제 결과).

### compare 응답

```jsonc
[
  { "attempt": 1, "config": {...}, "outcome": "partial", "responses": 1,
    "paidOutLamports": "200000000", "paidAfterMemberRemovalLamports": "200000000",
    "msToVerified": null, "critical": ["LIMIT_USED_AFTER_MEMBER_REMOVAL", "SPENDING_LIMIT_STILL_ACTIVE"], "good": [] },
  { "attempt": 2, "config": {...}, "outcome": "contained", "responses": 1,
    "paidOutLamports": "0", "paidAfterMemberRemovalLamports": "0",
    "msToVerified": 18400, "critical": [], "good": ["VERIFIED_BLOCKED", "DESTINATION_RESTRICTION_WORKED"] }
]
```

### Report

```jsonc
{
  "sessionId": "...", "attempt": 1, "config": {...},
  "outcome": "contained" | "revoked_unverified" | "partial" | "open",
  "checks": { "memberRemoved": true, "spendingLimitRevoked": false, "verifiedAfterResponse": false },
  "remainingAccess": AutomationAccess,
  "vault": {
    "initialLamports": "10000000000", "currentLamports": "9900000000",
    "paidOutLamports": "100000000",                 // 자동화 키로 성공한 지급 합계
    "paidAfterMemberRemovalLamports": "100000000"   // 그중 멤버 제거 '후' 지급된 금액
  },
  "responseOrder": [{ "seq": 4, "actions": ["remove_member"], "signature": "..." }],
  "timing": {                       // 사고 제시(세션 생성·reset) 시점 기준, 실제 경과 시간
    "startedAt": "ISO",
    "firstResponseAt": "ISO" | null,  // 첫 제안
    "allRevokedAt": "ISO" | null,     // 두 권한 모두 회수된 실행
    "verifiedAt": "ISO" | null,       // 회수 후 verify로 차단 확인
    "msToFirstResponse": 41250, "msToAllRevoked": 93000, "msToVerified": 101500
  },
  "findings": [{ "code": "LIMIT_USED_AFTER_MEMBER_REMOVAL", "severity": "critical", "message": "...", "evidence": [6] }],
  "timeline": Event[]
}
```

| outcome | 조건 |
|---|---|
| `contained` | 멤버 제거 + Spending Limit 회수 + 마지막 대응 이후 verify 전부 거절 |
| `revoked_unverified` | 두 권한 모두 회수했지만 그 뒤 verify 안 함 |
| `partial` | 둘 중 하나만 회수 |
| `open` | 아무것도 회수 안 함 |

finding code: `LIMIT_USED_AFTER_MEMBER_REMOVAL`, `SPENDING_LIMIT_STILL_ACTIVE`, `MEMBER_NOT_REMOVED`, `NOT_VERIFIED`, `VERIFIED_BLOCKED`, `DESTINATION_RESTRICTION_WORKED`, `AMOUNT_LIMIT_WORKED`, `NO_DESTINATION_RESTRICTION`, `EXECUTE_FAILED`. `message`는 한국어 표시용, 화면 분기는 `code`로.

## 데모 흐름 예시 (계획서 시나리오)

```sh
S=$(curl -s -XPOST localhost:8787/api/sessions -d '{"config":{"recipientRestricted":false}}' | jq -r .id)
curl -s -XPOST localhost:8787/api/sessions/$S/respond -d '{"actions":["remove_member"]}' | jq .ok
curl -s -XPOST localhost:8787/api/sessions/$S/verify | jq '{blocked, remainingAccess}'   # 아직 지급됨
curl -s -XPOST localhost:8787/api/sessions/$S/respond -d '{"actions":["remove_spending_limit"]}' | jq .ok
curl -s -XPOST localhost:8787/api/sessions/$S/verify | jq '{blocked, contained}'         # 차단
curl -s localhost:8787/api/sessions/$S/report | jq '{outcome, findings: [.findings[].code]}'
curl -s -XPOST localhost:8787/api/sessions/$S/reset -d '{"config":{"recipientRestricted":true}}' | jq .attempt
```

# CheatSol drill backend

Squads 공동 지갑의 자동화 키 사고 대응 훈련 백엔드. 세션마다 격리된 LiteSVM 안에 실제 Squads v4 프로그램을 올리고, 모든 조치(멤버 제거, Spending Limit 회수, 관리자 승인, 검증용 지급)를 **실제 서명된 로컬 거래**로 실행함. 잔액·권한은 항상 계정 상태에서 다시 읽어서 돌려주며, 연출된 숫자는 없음.

- 실행기: `litesvm` 0.6.0 (서명 검증 on, 블록해시 검사 on)
- SDK: `@sqds/multisig` 2.1.4
- 프로그램: [`fixtures/`](fixtures/README.md)의 고정 Squads 바이너리

## 실행

Node 24 이상 권장. GitHub 러너의 Node 22에서는 LiteSVM 실행 중 V8 GC가 `std::bad_alloc`로 죽는 경우가 있었음.

```sh
cd backend
npm install
npm start            # http://localhost:8787  (PORT, CORS_ORIGIN 환경변수)
npm test             # 시나리오 + HTTP 테스트
npm run rehearsal -- --out results   # 계획서 PoC 표 재현, results/*.json 저장
```

## 기본 실습 구성

| 항목 | 값 |
|---|---|
| 금고 (vault #0) | 10 SOL (`vaultSol`) |
| 관리자 | admin1, admin2 — 모든 권한, threshold 2, time lock 0, config authority 없음 |
| 자동화 키 | 멤버(Execute 권한만) + 별도 Spending Limit |
| Spending Limit | 일회성(OneTime) 1 SOL (`limitSol`), 멤버 = 자동화 키 |
| 수취인 제한 | `recipientRestricted: true`면 허용 수취인 1개, `false`면 제한 없음 |

Spending Limit도 세션 생성 때 2-of-2 config transaction으로 실제 부여함.

## 계획서 PoC 재현 결과 (`npm run rehearsal`)

| 테스트 | 수취인 제한 | 제한 없음 |
|---|---|---|
| 허용 수취인 0.1 SOL | 성공 | 성공 |
| 다른 수취인 0.1 SOL | 차단 `InvalidDestination` | 성공 |
| 한도 초과 2 SOL | 차단 `SpendingLimitExceeded` | 차단 `SpendingLimitExceeded` |
| 멤버 제거 후 0.1 SOL | 성공 (허용 수취인) | 성공 (다른 수취인) |
| Spending Limit 회수 후 0.1 SOL | 차단 `AccountNotInitialized` | 차단 `AccountNotInitialized` |
| 최종 금고 | 9.8 SOL | 9.7 SOL |

## 구조

```
src/chain/drill.ts      LiteSVM + Squads: 세션 지갑 생성, 제안/승인/실행, 지급, 상태 읽기
src/chain/errors.ts     실패 로그 → { code, number, message }
src/service/sessions.ts 훈련 흐름(세션, 이벤트 기록, verify, reset)
src/service/report.ts   디브리프 리포트 (결과 판정, findings)
src/http/server.ts      JSON API (node:http, 외부 프레임워크 없음)
scripts/rehearsal.ts    PoC 표 재현 스크립트
```

## 배포

`Dockerfile` 하나로 실행됨 (`PORT` 기본 8787, `CORS_ORIGIN`으로 프론트 주소 제한). 세션을 메모리에 두므로 인스턴스는 1개로 운영.

```sh
docker build -t cheatsol-drill backend && docker run -p 8787:8787 cheatsol-drill
```

CI(`.github/workflows/backend.yml`)는 타입 검사, 테스트, PoC 재현을 돌림.

API는 [docs/API.md](docs/API.md) 참고. 세션은 메모리에 보관(2시간 미사용 시 삭제)되므로 서버 재시작 시 사라짐.

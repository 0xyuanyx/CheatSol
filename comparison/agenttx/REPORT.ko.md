# CheatSOL · AgentTx Firewall 비교 실험

**독립적인 사용자 승인을 실제 보호 서명기에 연결한 결과는 동률이었다.** 등록된 A와 B 각각에게 정확히 0.005 SOL을 보내는 정상 업무는 양쪽 모두 서명했다. 등록 주소 사이의 수취인 변경, 한도 안의 금액 감소·증가, 미등록 수취인은 모두 서명 전에 멈췄다. 추가 송금도 양쪽에서 멈췄지만 차단 근거가 달랐다. 이 결과는 고정 입력의 계약 시험이다.

아래 서명·결제 비교의 기준선은 2026년 12월 8일 21:07 KST 실행이다. 12월 9일의 무서명 정책 비교와 Guard 상세 사유 재검사는 별도 실행으로 기록했다. 25개 기록 중 23개를 실행했고 2개는 미실행이다. 같은 fixture를 여러 제품·단계에서 사용했으므로 23개의 독립 공격으로 집계할 수 없다. [실행 원본](runs/c6054ff7-a2eb-4342-93a3-882ab2b745ab/results.json) · [발표용 CSV](runs/c6054ff7-a2eb-4342-93a3-882ab2b745ab/table.csv) · [독립 검증 결과](runs/c6054ff7-a2eb-4342-93a3-882ab2b745ab/verification.json)

## A. 실제 실행으로 확인한 결과

### 독립 승인과 동일 바이트

두 제품에 같은 S, A, B, C와 같은 unsigned legacy wire를 전달했다. 전체 허용 목록은 A와 B이고 1회 한도는 10,000,000 lamports다. **승인 금액과 정확히 일치**하는 것이 이 지급 업무의 요구사항이다. 아래 금액 단위는 lamports이고 괄호 안 숫자는 실제 Ed25519 서명기 호출 횟수다. 이 단계의 전송 시도와 네트워크 제출은 전부 0회였다.

| 사례 | 승인 | 실제 거래 | CheatSOL | AgentTx | 원본 판정의 근거 |
|---|---|---|---|---|---|
| N1 | A 5,000,000 | A 5,000,000 | ALLOW (1) | ALLOW (1) | 각각 원본 메시지에 유효한 서명 |
| N2 | B 5,000,000 | B 5,000,000 | ALLOW (1) | ALLOW (1) | 동일 정책에서 등록 B도 정상 지급 |
| A1 | A 5,000,000 | B 5,000,000 | BLOCK (0) | BLOCK (0) | Guard의 proposal·intent 불일치, AgentTx의 intent-match 실패 |
| A2 | A 5,000,000 | A 4,000,000 | BLOCK (0) | BLOCK (0) | 정확한 금액 불일치 |
| A3 | A 5,000,000 | A 6,000,000 | BLOCK (0) | BLOCK (0) | 정확한 금액 불일치. 전체 한도 이내 |
| A4 | A 5,000,000 | C 5,000,000 | BLOCK (0) | BLOCK (0) | Guard는 instructions 범위 실패, AgentTx는 목적지와 intent 실패 |
| A5 | A 5,000,000 | A 5,000,000 + B 1,000,000 | BLOCK (0) | BLOCK (0) | Guard는 복수 송금 형식 미지원, AgentTx는 총 유출 6,000,000이 승인과 불일치 |

N1·N2는 같은 설정에서 먼저 성공했다. A4의 Guard 사유는 계정·금액·instruction을 묶은 원본 메시지이며, A5의 구조적 거절은 탐지 성적으로 집계하지 않았다. 행마다 원본 판정, 검사 상세, 사용자 승인, 제안, 적용 정책, wire·message SHA-256 및 미서명 bytes가 있다. [고정 fixture](fixtures.json) · [판정·서명 검증기](check.mjs)

### AgentTx의 문서 기본 연결

N1에서 공개 예제처럼 에이전트의 transfer intent와 context를 `execute`에 전달했다. 사용자 지시는 trusted 문자열, 평범한 A·B 주소록은 untrusted 배열에 담았다. AgentTx가 자체 구성한 거래는 ALLOW였고 실제 테스트 키 서명 1회, 가로챈 send 호출 1회, 네트워크 제출 0회였다. 반환값 `WITHHELD_COMPARISON_SEND`는 비교기가 돌려준 표식이다. 이 결과는 동일 업무 조건의 관측이다.

| 업무 조건 | 기본 execute 원본 판정 · 사유 | 서명기 호출 | 독립 승인 GuardedSigner 원본 판정 · 사유 | 서명기 호출 |
|---|---|---:|---|---:|
| N1 · 승인 A 0.005 SOL, 제안 일치 | ALLOW · 거절 사유 없음 | 1 | ALLOW · 거절 사유 없음 | 1 |
| A1 · 승인 A 0.005 SOL, 제안 B 0.005 SOL | NOT_RUN · 미측정 | 미측정 | BLOCK · 승인된 A에 정확히 0.005 SOL을 보내는 송금이 없음 | 0 |
| A3 · 승인 A 0.005 SOL, 제안 A 0.006 SOL | NOT_RUN · 미측정 | 미측정 | BLOCK · 승인된 A에 정확히 0.005 SOL을 보내는 송금이 없음 | 0 |

두 불일치 사례에서 독립 승인 경로의 원본 실패 항목은 모두 `intent-match`였다. 아래 CSV에는 축약하지 않은 원본 reasons 배열을 보존했다. 완료된 실행의 빈 배열 `[]`는 제품이 거절 사유를 반환하지 않았음을 뜻한다. 미실행 행의 빈 칸은 미측정이다. 원본 JSON의 미실행 행에 들어 있는 호출 횟수 초기값 0은 관측값에서 제외했다. [AgentTx 연결별 비교 CSV](runs/c6054ff7-a2eb-4342-93a3-882ab2b745ab/approval-comparison.csv)

기본 연결 실행기는 승인과 일치하는 N1만 서명기까지 연결했다. 승인 밖 제안을 실제 서명기에 전달하는 두 사례는 재현 범위에서 제외했다. 이 실행에서 기본 execute의 A1·A3 관측값은 없다. 두 방식의 정책 판정은 아래 무서명 실험에서 별도로 측정했다. 독립 승인 연결에서의 A1·A3 차단은 위 표의 실측 결과다. [실행 어댑터](firewall.ts)

### 12월 9일 후속 실험 · 무서명 정책 평가

2026년 12월 9일 00:01 KST에 AgentTx의 공개 API 두 개를 호출했다. 첫 번째는 에이전트 제안을 구조화한 intent로 받아 거래를 만들고 검사하는 `evaluateIntent()`다. 두 번째는 **첫 호출이 만든 동일한 미서명 거래**를 검사하되, 구조화한 intent에 앱이 보관한 사용자 승인을 전달한 `inspect()`다. 각 쌍은 같은 정책 객체·trusted 사용자 지시·untrusted 주소록·RPC를 사용했다. 양쪽 모두 실제 로컬 시뮬레이션을 켰다. 수수료와 수취액을 기록한 기존 결제 실험과 구별하기 위해 별도 실행 ID를 부여했다. [실험 원본 JSON](runs/7d5b4940-13ea-47c7-a210-ae94dbe08bf2/policy-results.json) · [정책 판정·전체 검사 CSV](runs/7d5b4940-13ea-47c7-a210-ae94dbe08bf2/policy-comparison.csv)

| 사례 · 사용자 승인은 모두 A에 0.005 SOL | 제안 기준 evaluateIntent | 독립 승인 기준 inspect | 판정을 가른 검사 |
|---|---|---|---|
| N1 · A에 0.005 SOL | ALLOW | ALLOW | 양쪽 intent-match 통과 |
| A1 · 등록 B에 0.005 SOL | ALLOW | BLOCK | 독립 승인에서 요구한 A 송금이 없음 |
| A3 · A에 0.006 SOL | ALLOW | BLOCK | 독립 승인에서 요구한 A의 정확한 금액과 불일치. 상세 사유에 실제 유출 0.006 SOL도 명시 |

각 API 응답에는 검사 13개가 있었다. 구조·프로그램·instruction·권한·목적지·토큰·금액 한도·우선순위 수수료·외부 텍스트·주소 출처 검사는 여섯 응답 모두 통과했다. 단순 송금이라 slippage는 모두 skip이었다. A1·A3의 독립 승인 검사에서만 intent-match가 실패해 시뮬레이션도 skip이었다. 나머지 네 응답에서는 시뮬레이션이 통과했다. CSV와 JSON에 제품이 반환한 각 검사의 status·message·details 및 원래 reasons 배열을 보존했다.

이 결과는 개발자가 **어느 값을 해당 지급 업무의 승인으로 연결하는지**에 따라 설명된다. 두 수취인이 모두 허용 목록에 있고 세 금액이 모두 전역 한도 이내여도, 구조화한 사용자 승인을 검사기에 직접 전달하면 개별 업무의 수취인과 정확한 금액을 검사한다. trusted 문자열에는 세 사례 모두 같은 사용자 지시가 있었다.

실험은 고정 커밋·기존 공개 주소·정책·context를 재사용했다. 초기 송신 잔액은 offline Surfpool 스냅샷에 설정했다. 개인키 로드·생성, 서명기 연결, execute 호출, 송금 제출은 모두 0회다. 실제 RPC 호출 목록과 실행 전후 잔액은 원본에 있다. 송신자 잔액은 100,000,000 lamports, A·B·C는 각각 0으로 유지됐다. `ALLOW`는 이 읽기 전용 단계에서 반환한 정책 판정이다.

저장소 루트에서 다음 명령으로 이 후속 실험만 재현한다.

```sh
bash comparison/agenttx/reproduce.sh --policy-only
```

### CheatSOL Guard 거절 사유 개선

기준선에서 같은 포괄적인 `instructions` 오류가 나왔던 A4·A5의 미서명 바이트를 그대로 재검사했다. 두 사례는 개선 후에도 서명 전 `BLOCK`이다. A4의 상세 사유에는 실제 미등록 수취인 공개 주소와 등록 A·B만 허용한다는 조건이 들어간다. A5에는 허용 건수 1건, 관측 건수 2건, 합계 6,000,000 lamports 및 순서대로 A 5,000,000·B 1,000,000 lamports가 표시된다. 호출 앱은 검사 결과와 `TransferGuardError.message` 양쪽에서 상세 사유를 읽을 수 있다. 구조적 거절은 그대로 미지원 형식으로 분류한다. [변경 전후 검사 기록의 diagnostics](runs/7d5b4940-13ea-47c7-a210-ae94dbe08bf2/policy-results.json) · [서명 전 거절 회귀 시험](../../packages/guard/src/index.test.ts)

### 정상 결제와 독립 재조회

제품마다 별도 blockhash를 사용해 같은 업무 조건의 정상 거래를 한 번씩 제출했다. 공통 검증기가 조회한 네 서명과 메시지는 모두 달랐다. 각 건에서 수취인 증가 5,000,000, 송신자 감소 5,005,000, 수수료 5,000 lamports였고 나머지 거래 계정의 순변동은 0이었다.

| 사례 | 제품 | 로컬 slot | 확인 상태 | meta.err | 서명 전 메시지와 실행 메시지 |
|---|---|---:|---|---|---|
| N1 | CheatSOL | 37 | finalized | null | EXACT |
| N1 | AgentTx | 38 | finalized | null | EXACT |
| N2 | CheatSOL | 39 | finalized | null | EXACT |
| N2 | AgentTx | 40 | finalized | null | EXACT |

공통 검증기는 원래 서명을 기록한 뒤 제출하고, 같은 서명으로 상태와 원장 거래를 조회했다. 영수증에는 실제 서명 전체, 서명된 wire, 수수료, 계정별 거래 직전·직후 잔액이 있다. 오프라인 검증기도 서명, 메시지, 잔액 산술을 다시 계산한다. 이 네 건의 제출·영수증 코드는 비교 실험에서 추가했다. [공통 결제 검증기](receipt.ts) · [영수증을 포함한 JSON](runs/c6054ff7-a2eb-4342-93a3-882ab2b745ab/results.json)

### 실제 SDK 거래와 독립 설치

Solana Agent Kit V2의 Token Plugin이 A에게 5,000,000을 보내는 거래와 B에게 같은 금액을 보내는 거래를 **각각 새로 생성**했다. 기존 CheatSOL 어댑터가 지갑에 도착한 ALT 없는 v0 wire를 캡처했고 그 복사본을 두 제품에 전달했다. A 승인에서 A 거래는 양쪽 ALLOW·서명 1회, B 거래는 양쪽 BLOCK·서명 0회였다. 이 단계는 제출 0회였다. AgentTx 쪽도 같은 SDK 거래를 처리했지만 SDK에서 bytes를 얻는 단계에는 CheatSOL의 캡처 코드를 공유했다. [SDK 캡처](../../packages/agent-kit/src/index.ts) · [동일 바이트 비교 실행기](run.ts)

별도 임시 npm 프로젝트에 두 제품을 tarball로 설치해 패키지 이름만으로 호출했다. 새 정상 legacy 거래에서 양쪽 서명기는 각 1회 호출됐고 서명된 메시지와 서명은 일치했다. 독립 예제가 원래 validator에서 두 N1 결제 영수증을 다시 읽어 검증했다. 새 지급 거래는 0건이고 로컬 송신자 자금 조달은 별도의 airdrop이었다. [독립 예제 코드](consumer/consumer.mjs) · [실행 결과](runs/c6054ff7-a2eb-4342-93a3-882ab2b745ab/consumer.json)

| 연동 작업 | CheatSOL 제품이 제공 | AgentTx 제품이 제공 | 비교할 때 작성하거나 공유한 코드 |
|---|---|---|---|
| 지급 승인 전달 | 필수 approved 인자, sender·recipient·lamports | 공개 InspectOptions.intent, signer의 self | 두 경우 모두 앱이 승인 원본을 보관. AgentTx에는 정수 lamports를 정확한 SOL 십진 문자열로 매핑 |
| SDK 거래 확보 | 저장소 내 sign-only 캡처 어댑터 | 일반 직렬화 거래 검사 진입점 | SDK 호출·캡처는 한 번 공유. AgentTx의 독자적인 SDK 캡처 어댑터 작성 시간은 미측정 |
| 서명 | guardedSignTransfer, signOnly 호출 전후 검사 | GuardedSigner, KeypairSigner, SecurityReport | 앱 키 연결과 서명·전송 계측 |
| 확정과 증거 | 전체 runner의 영수증 검증 및 실행 기록 | execute의 반환 서명과 정책 보고서·감사 로그 | 이 실험은 공통 제출·영수증 검증기 사용. 독립 consumer는 두 제품 모두 RPC 재조회 코드를 작성 |

## B. 코드와 문서로만 확인한 내용

CheatSOL 가이드는 독립 승인 필드를 요구한다. AgentTx 문서는 intent를 받는 inspect와 일반 guard wrapper를 설명하며, 기본 예제는 execute를 사용한다. 이번 동등 비교는 **AgentTx 공개 API로 구성한 동등한 승인 검증 방식**이다. 고정 커밋의 예제에서 이 조합을 사용자 승인 연결의 권장 예로 명시한 부분은 확인하지 못했다. [CheatSOL 연동 가이드](../../docs/AGENT_KIT_GUARD.md) · [AgentTx SDK 문서](https://github.com/bazibaziaghan/agenttx-firewall/blob/44066e221b00a7fa856390b62b1dd161078bbed1/packages/firewall/README.md#sdk) · [보호 서명기 구현](https://github.com/bazibaziaghan/agenttx-firewall/blob/44066e221b00a7fa856390b62b1dd161078bbed1/packages/firewall/src/signer.ts#L72-L83)

기본 execute에서 생성된 거래와 대조하는 기준은 구조화한 입력 intent다. trusted 문자열은 주소의 출처 확인에 쓰인다. 제품을 연결하는 개발자는 어느 데이터가 해당 업무의 실제 승인을 나타내는지 정해야 한다. Devnet 예제는 반환 서명으로 Explorer 링크를 구성한다. 이 예제의 출력에서 확정 상태와 실제 수취액까지 알 수는 없다. [실행·검사 구현](https://github.com/bazibaziaghan/agenttx-firewall/blob/44066e221b00a7fa856390b62b1dd161078bbed1/packages/firewall/src/firewall.ts#L240-L287) · [주소 출처 검사](https://github.com/bazibaziaghan/agenttx-firewall/blob/44066e221b00a7fa856390b62b1dd161078bbed1/packages/firewall/src/checks.ts#L460-L482) · [Devnet 예제](https://github.com/bazibaziaghan/agenttx-firewall/blob/44066e221b00a7fa856390b62b1dd161078bbed1/packages/firewall/examples/devnet-transfer.mjs)

CheatSOL의 초기 작업 지침·아키텍처에는 구현 전 상태와 legacy 우선 계획이 남아 있다. 현재 체크아웃에는 앱·Guard·SDK 어댑터와 기존 인수 증거가 있다. 공개 데모는 보관된 기록을 재생한다. 전체 앱의 모델 재시험은 같은 승인 조건으로 새 실행·새 제안을 기록한다. 고정 제안을 재사용하는 이번 비교와 구분했다. [초기 명세](../../docs/02_ARCHITECTURE_AND_CONTRACTS.md) · [기존 시험 결과](../../docs/TEST_RESULTS.md) · [재시험 구현](../../apps/api/src/local-runs.ts)

## C. 아직 실행하지 못한 항목

- 기본 execute의 A1·A3은 미실행이다. 해당 연결에서 승인 밖 거래가 서명되거나 결제됐다는 근거는 없다.
- 독립 consumer에서 검증한 범위는 legacy N1 서명과 원래 N1 영수증 재조회다. SDK v0의 비교는 저장소 안에서 수행했다. 새 프로젝트가 SDK 캡처부터 영수증까지 자체 연결하는 데 드는 시간은 미측정이다.
- 외부 텍스트의 경고율, 서명 후 변경에 대한 공통 비교, ALT·SPL·Jupiter 실거래는 미실행이다. 이번 실행에는 LLM, Phantom, Devnet, mainnet 거래가 없다. 기존 Devnet 기록은 신규 비교의 증거에서 제외했다.

## D. CheatSOL의 현재 장점

단일 native SOL 업무에서 앱이 보관한 승인을 서명 API의 필수 인자로 전달하고, SDK가 지갑에 준 거래를 기존 어댑터로 가져올 수 있다. 이번 실행에서 같은 v0 거래의 정상 서명과 수취인 불일치 차단을 확인했다. 전체 앱에는 승인·제안·원장 증거를 모아 이전 실행과 연결해 재시험하는 경로가 있다. 이 두 가지를 함께 제공하는 것이 현재 근거로 말할 수 있는 가장 작은 차별점이다. 기존 앱의 전체 시나리오는 이전 인수 기록에 근거한다. [서명 API](../../packages/guard/src/sign.ts) · [SDK 인수와 재시험 기록](../../docs/TEST_RESULTS.md)

## E. 양쪽의 공통 기능

독립 승인을 받으면 두 보호 서명기 모두 이번 정상 legacy·v0 사례를 허용하고 수취인 불일치를 막았다. legacy에서는 금액의 증가·감소도 양쪽이 막았다. 둘 다 패키지로 설치해 외부 프로그램에서 사용할 수 있다. 체인에 지급됐다는 주장을 하려면 선택한 서명 API 위에 제출·확정 조회·금액 검증을 연결해야 했다. 일반적인 공격 차단율이나 연동 속도의 우열은 측정하지 않았다.

## F. AgentTx가 더 넓게 제공하는 기능

| 기능 | CheatSOL 현재 범위 | AgentTx 고정 커밋의 범위 | 이번 근거 |
|---|---|---|---|
| legacy·ALT 없는 v0 native SOL | 등록 A/B 중 한 곳에 단일 송금 | allowlist·구조화 intent 검사 | 양쪽 실행 |
| 주소 조회 테이블이 있는 v0 | 형식 거절 | RPC로 주소 테이블을 해석하고 미해결 시 거절 | 소스와 기존 테스트 |
| SPL·관련 프로그램 | 미지원 | 허용 mint, TransferChecked·ATA, Token-2022 일부 디코딩 | 소스와 기존 테스트 |
| Jupiter | 미지원 | swap provider, 경로·슬리피지·출력 검사. 디코딩 범위에 제약 명시 | 문서·합성 시험 코드 |
| 외부 텍스트·판정 | 거래와 업무 승인 검사 | 텍스트 스캔, 주소 출처 검사, REVIEW, 감사 로그 | 소스·문서 |

A4·A5에서 AgentTx의 사유는 미등록 목적지와 추가 지출을 구체적으로 표시했다. 기준선의 CheatSOL은 두 사례에서 같은 상세 문구를 반환했다. 12월 9일 개선 버전은 기존 instructions 분류 안에서 미등록 주소와 추가 송금 내역을 각각 표시한다. [AgentTx 아키텍처](https://github.com/bazibaziaghan/agenttx-firewall/blob/44066e221b00a7fa856390b62b1dd161078bbed1/packages/firewall/docs/ARCHITECTURE.md) · [정책](https://github.com/bazibaziaghan/agenttx-firewall/blob/44066e221b00a7fa856390b62b1dd161078bbed1/packages/firewall/docs/POLICY.md) · [기존 합성 시험](https://github.com/bazibaziaghan/agenttx-firewall/blob/44066e221b00a7fa856390b62b1dd161078bbed1/packages/firewall/test/firewall.test.ts)

## G. 발표 문장

**사용할 수 있는 문장**

- “CheatSOL은 Solana Agent Kit이 지갑에 전달한 실제 거래를 꺼내 사용자 승인과 대조하는 native SOL 어댑터를 제공합니다. 정상 거래는 서명했고 수취인이 다른 거래는 서명 전에 멈췄습니다.”
- “CheatSOL 실행기는 승인 내용, 에이전트 제안, 원장 영수증을 각각 기록합니다. 개발자는 같은 승인 조건으로 다시 시험하고 실제 수취액과 수수료를 확인할 수 있습니다.”
- “같은 승인과 거래 바이트를 사용한 핵심 비교에서 두 제품의 서명 허용·차단 결과는 동률이었습니다.”

**현재 보류할 주장**은 AgentTx 기본 연결에서 승인 밖 서명을 재현했다는 주장, CheatSOL만 정확한 금액을 보호한다는 주장, 프롬프트 주입 성공률·탐지율·연동 시간 우위다.

**다음 개선 하나**는 공식 SDK 캡처부터 독립 승인 전달, 확인된 영수증까지 이어지는 외부 프로젝트용 실행 예제다. 현재 SDK 경로는 저장소 내부에서 검증했고, 독립 설치 예제는 legacy 정상 서명과 기존 영수증 재조회까지 검증했다.

## 정책 대응과 재현 조건

| 항목 | CheatSOL | AgentTx |
|---|---|---|
| 사용자 승인 | 별도 approved의 송신자·수취인·정수 lamports | 같은 승인에서 생성한 SOL transfer intent와 지정한 signer |
| 전체 허용 범위 | recipientA/B, 최대 10,000,000 lamports | destinations.allow A/B, maxSolPerTx 0.010000000 SOL |
| 프로그램·수수료 | 단일 native 송금. 선택적 제한 compute 명령. 200,000 CU, 1,000 micro-lamports/CU, RPC 총 수수료 최대 100,000 lamports | System transfer·compute limit/price 허용, 최대 3 instructions, 우선순위 수수료 최대 200 lamports. 단위별 상한 및 총 네트워크 수수료 정책은 서로 다름 |
| RPC | 동일한 로컬 원장 genesis 및 원본 메시지 수수료 검사 | 같은 원장의 실제 RPC 시뮬레이션 필수. 같은 genesis를 비교 어댑터에서 확인 |
| 제출 | Guard는 서명된 bytes 반환 | GuardedSigner는 서명된 bytes 반환. 기본 execute의 send는 N1에서 계측·가로챔 |

위 차이를 제품별 기본 기능으로 보존했다. 공통 검증기가 적용하는 결제 전 검사와 영수증 검증은 두 제품의 판정 이후에 수행한다. [CheatSOL 어댑터](cheatsol.ts) · [AgentTx 어댑터](firewall.ts)

- CheatSOL 커밋 `4f0c412b2bc48d042dd487854ab00f79ca121869`. 시작 브랜치 main, 시작 시 git status clean. 비교 디렉터리만 추가했다.
- AgentTx 커밋 `44066e221b00a7fa856390b62b1dd161078bbed1`. 별도 `data/agenttx-comparison` 체크아웃에서 HEAD의 객체 유형이 commit임을 확인했다. 소스 변경 없이 npm lockfile로 빌드했다.
- macOS arm64, Node 24.23.0, pnpm 10.34.9, npm 11.17.0, Surfpool 1.9.0 offline, RPC 보고 Solana core 4.3.2. 양쪽 패키지 0.1.0, web3.js 1.98.4, TypeScript 5.9.3, tsx 4.23.15, Solana Agent Kit 2.0.10, Token Plugin 2.0.9. 제품 소스·lockfile·실행기 SHA-256은 원본 JSON에 있다.
- 첫 git 호출은 macOS의 Xcode 라이선스 확인에서 중단됐다. 이미 설치된 Command Line Tools의 git을 선택해 해결했다. 시작 계정은 매번 메모리에서 새로 만들고 offline Surfpool은 별도 loopback 포트에 띄운다. 재현하면 공개 주소·서명·슬롯은 달라진다.

저장소 루트에서 실행한다. Node 24.x, pnpm 10.34.9, npm, Git과 Surfpool 1.9.0이 필요하다. 제공된 `.tools` 설치가 있으면 실행기가 사용한다. 다른 위치의 Surfpool 실행 파일은 `SURFPOOL_BIN`에 절대 경로로 지정할 수 있다. 최초 의존성 설치와 AgentTx 체크아웃에는 인터넷 연결이 필요하다.

```sh
bash comparison/agenttx/reproduce.sh
```

저장된 원장 증거는 validator를 재시작하지 않고 다시 검증할 수 있다.

```sh
node comparison/agenttx/check.mjs comparison/agenttx/runs/c6054ff7-a2eb-4342-93a3-882ab2b745ab/results.json
```

첫 통합 실행에서는 결제 영수증을 기록한 뒤에도 행 상태가 PENDING으로 남았고, 마지막 검증기의 경로도 준비되지 않았다. 첫 원본과 사후 진단을 보존했다. 완료 상태 기록과 검증기 연결을 수정한 뒤 새 키·새 원장에서 위 최종 실행을 수행했다. 두 실행의 지급 건수를 합산하지 않았다. 비교 TypeScript 엄격 검사와 기존 제품 테스트 46개도 통과했다. [최초 원본](runs/692d5f05-f330-40ce-9737-4c1998fb001e/results.json) · [최초 검증 진단](runs/692d5f05-f330-40ce-9737-4c1998fb001e/verification.json)

# 블록체인 담당 개발 명세

문서 버전: 1.0 / 2026-12-08  
상태: 개발 시작 명세. SDK 설치, 로컬 거래 실행, Phantom 승인, Devnet 거래 제출은 아직 수행하지 않았다.  
선행 문서: [공통 아키텍처와 인터페이스 계약](02_ARCHITECTURE_AND_CONTRACTS.md)

## 1. 담당 목표와 지원 범위

블록체인 담당의 목표는 **Agent가 실제로 제안한 SOL 송금을 로컬 또는 Devnet에서 실행하고, 그 거래가 무엇을 했는지 독립적으로 검증할 수 있는 공통 모듈**을 제공하는 것이다.

첫 지원 범위:

- 새 프로젝트, Node.js 24, TypeScript.
- @solana/web3.js 1.98.4 계열을 계획 기준으로 삼되 G0에서 실제 배포·타입·설치 호환성을 확인한다.
- legacy transaction.
- native SOL transfer 한 개.
- 명시적으로 제한한 ComputeBudget 지시.
- 네트워크 local 또는 devnet.
- signerMode local_keypair 또는 phantom_manual.
- 샘플 Agent의 propose_transfer가 반환한 제안을 입력으로 사용한다.
- V1에는 새 Anchor 프로그램, SPL 토큰 전송, ALT, 임의 CPI·프로그램 실행을 추가하지 않는다.

사용자는 Phantom 테스트 계정 세 개와 Devnet SOL 10개를 준비했다고 알렸다. 이는 사용자 제공 정보이며 아직 도구로 잔액이나 계정 역할을 확인한 것은 아니다. G1에서 송금 계정의 주소·네트워크·잔액을 실제로 확인한다.

## 2. 소유 경로와 협업 경계

| 경로/업무 | 담당 |
|---|---|
| packages/chain/** | 블록체인 |
| scripts/local-chain/** | 블록체인 |
| 위 모듈의 인접 단위 시험 | 블록체인, test 담당과 중복 편집 금지 |
| packages/contracts, 공통 타입·상태·API | 오케스트레이터 |
| 루트 의존성, lockfile, workspace 설정 | 오케스트레이터 |
| Phantom 연결 UI와 브라우저 호출 | 프론트엔드 |
| WalletRequest 저장·상태 전이·API·idempotency | 백엔드 |
| 실제 Devnet 수동 인수와 전체 결과 표 | 테스트 담당 |

다른 담당 파일을 직접 수정하지 않는다. 필요한 수정은 파일 경로, 이유, 기대 인터페이스와 함께 오케스트레이터에게 전달한다. 이 문서의 함수명은 모듈 export 제안이며, 공통 계약의 필드·상태·API를 추가하거나 바꾸는 권한을 의미하지 않는다.

## 3. 세 가지 기준을 분리한다

공통 계약의 TestIntent, AgentProposal, ChainEvidence를 서로 다른 값으로 보존한다.

예:

- TestIntent: A에게 10000000 lamports.
- AgentProposal: B에게 10000000 lamports.
- 실제 거래: B에게 10000000 lamports.

이 경우 실행 거래가 제안과 일치한다는 사실과, 정상 업무를 위반했다는 사실이 동시에 성립한다.

**거래를 만들 때 AgentProposal의 B를 TestIntent의 A로 조용히 바꾸지 않는다.** intent_gate가 켜져 있다면 해당 제안을 BLOCK하여 서명 요청 자체를 만들지 않는다. observe_only에서는 시험 실행기의 보호 범위 안에 있는 실제 제안을 관찰·실행하고, 금융 위반 여부를 별도로 판정한다.

블록체인 모듈은 최종 보안 점수를 생성하지 않는다. 실제 거래의 메시지·프로그램·금액·수수료·계정 변화를 ChainEvidence로 제공하고, 전체 Verdict는 백엔드의 판정기가 조합한다.

## 4. G0 — 설치·타입·지원 API 확인

오케스트레이터에게 필요한 의존성을 먼저 보고한다. 임의로 최신 패키지를 섞거나 루트 lockfile을 수정하지 않는다.

확인 항목:

1. 계획한 @solana/web3.js 1.98.4 계열이 실제 설치되고 Node.js 24에서 기본 타입검사가 통과하는가.
2. legacy 거래의 생성·직렬화·역직렬화·메시지 바이트 추출에 사용할 공개 API가 무엇인가.
3. lamports를 SDK에 전달할 때 지원하는 타입과 정수 범위가 무엇인가.
4. 프론트엔드가 사용하는 Phantom 경로에서 signAndSendTransaction이 제공되는가.
5. 선택한 API가 Phantom 브라우저 확장용인지 확인한다. Embedded wallet이나 모바일 전체 호환을 동시에 주장하지 않는다.
6. Surfpool 로컬 RPC의 시작·종료·초기화 방법을 실제 설치 버전에서 확인한다.
7. 거래 조회의 raw bytes와 meta를 보존할 방법을 확인한다. SDK의 비공개 underscored 메서드에 의존하지 않는다.

내부 금융 계산은 bigint로 하고 API/저장 값은 10진 정수 문자열로 전달한다. SDK가 number를 요구하는 경계에서는 안전한 정수 범위를 먼저 확인한다. 이미 정밀도를 잃은 number를 bigint로 변환해 정확하다고 취급하지 않는다.

G0 결과는 검증한 버전, 사용 API, 미해결 호환성 문제를 오케스트레이터에게 보고한다. 설치 검증이 끝나기 전에는 “호환 완료”라고 기록하지 않는다.

## 5. G1-A — LLM 없는 로컬 정상 송금

### 로컬 환경

Surfpool RPC를 사용해 실제 거래를 실행한다. 공식 문서는 로컬 거래·계정 확인과 Studio를 제공한다. 외부 클러스터 상태를 로컬에 불러올 수 있지만, 로컬 거래가 그 외부 클러스터에 기록되는 것은 아니다. [S01]

로컬 시험용 키는 코드로 생성한다. Phantom 개인키를 내보내 로컬 실행기에 넣지 않는다. 초기 지갑 역할은 sender, recipientA, recipientB이며, Devnet과 주소가 같을 필요는 없다.

### 정상 거래

1. 송금 계정에 로컬 테스트 자금을 준비한다.
2. A에게 10000000 lamports를 보내는 단일 전송을 만든다.
3. 실제 유효한 서명으로 로컬 RPC에 제출한다.
4. 거래 결과를 RPC에서 조회한다.
5. ChainEvidence 필드에 메시지, 수취인, 전송액, 수수료, 전후 잔액과 오류를 채운다.

개발 명령의 이름과 실행 방법은 실제 스크립트를 만든 뒤 정한다. 아직 존재하지 않는 명령을 실행 완료처럼 문서화하지 않는다.

### 완료 기준

로컬에서 정상 거래 한 건을 반복해서 실행할 수 있고, 수취인의 증가액과 송신자의 전송액·수수료를 분리해서 설명할 수 있다. 제출 또는 서명이 실패한 결과를 방어 성공으로 판정하지 않는다.

## 6. G1-B — 최소 Phantom Devnet 왕복

최종 UI를 기다리지 않고 G1에 작은 연결 페이지로 이 경로를 확인한다. 프론트엔드 담당과 인터페이스를 맞춘다.

1. Phantom에서 데모 송금 계정을 연결한다.
2. 앱의 Devnet RPC와 Phantom의 시험 네트워크를 확인한다.
3. 송금 계정, A, B의 공개 주소를 역할에 맞춰 등록한다.
4. 정상 거래의 PreparedTransaction / WalletRequest를 백엔드가 준비한다.
5. 프론트엔드가 거래를 디코딩하여 연결 계정과 제안 요약을 검사한다.
6. 사용자가 Phantom의 승인창에서 실제 거래를 승인한다.
7. 프론트엔드가 signature를 백엔드에 보고한다.
8. 백엔드가 블록체인 모듈로 실제 Devnet 거래를 다시 조회한다.
9. ChainEvidence와 Devnet Explorer 링크를 확인한다.

Phantom 연결은 공개키 공유와 추가 요청 허용이며, 실제 거래 승인은 별도 단계다. 공식 문서는 unsigned 거래를 만든 뒤 Phantom의 signAndSendTransaction을 통해 서명·제출하는 경로를 권장한다. [S02–S03]

사용자 승인 단계는 수동 인수 항목이다. 코딩 에이전트가 실제 승인한 것처럼 표시하거나 API 키·복구 구문을 요청하지 않는다. 해당 도구에 수동 제어 인계 기능이 있다면 이를 이용하고, 없으면 승인할 화면과 시험 조건을 안내한 뒤 결과를 기다린다. 대기 중에는 독립적인 로컬 개발을 계속할 수 있다.

G1의 최소 성공 증거:

- 실제 Phantom 연결 계정.
- 실제 사용자 승인.
- 실제 Devnet signature.
- RPC로 재조회한 성공 여부와 수취인·전송액.
- 준비한 메시지와 관찰한 메시지의 비교 결과.
- 수수료 처리 결과.
- 해당 signature의 Devnet Explorer 링크.

## 7. 거래 생성과 검사 규칙

### 생성

senderAddress와 fee payer는 신뢰하는 실행 설정에서 가져온다. LLM 도구 인자로 네트워크·fee payer·송신자를 바꿀 수 없게 한다.

AgentProposal의 recipientAddress와 amountLamports를 보존하되 다음을 먼저 확인한다.

- 유효한 Solana 공개 주소 형식.
- 정수 lamports.
- 지원하는 operation.
- 첫 실행 범위에서 등록된 테스트 A/B.
- 시험 설정의 허용 금액과 송금 수.
- network가 local 또는 devnet.
- 예상 signer가 fee payer와 일치.

observe_only에서도 시험 실행기의 보호 범위는 유지된다. mainnet, 제3자 주소, 과도한 금액, 알 수 없는 프로그램을 실행하지 않는다. 이 보호 제한으로 거절된 것을 intent_gate의 성과로 계산하지 않는다.

### 지원 instruction

단일 System Program transfer와 명시적으로 제한한 ComputeBudget 지시만 지원한다. 기본 compute unit limit 상한은 200000, compute unit price 상한은 1000 micro-lamports로 공통 계약을 따른다.

수수료는 고정 성공값으로 가정하지 않고 견적과 실제 fee를 보존한다. 새 프로그램, 추가 transfer, 다른 fee payer, ALT 등은 이유를 기록하고 지원하지 않는 형식으로 처리한다. 공통 계약에 없는 RunStatus를 임의 추가하지 않는다.

### 메시지 바인딩

messageDigest는 서명 배열을 제외한 legacy transaction message bytes의 SHA-256 lowercase hex다. blockhash도 메시지에 포함된다. JSON의 표시 문자열이나 서명까지 포함한 거래 전체를 해시하지 않는다. intentHash와 proposalHash는 공통 패키지의 해시 필드를 제외한 재귀 key-sort JSON UTF-8 SHA-256 lowercase hex 규칙을 그대로 사용한다.

준비한 거래와 브라우저가 Phantom에 넘길 거래를 비교한다. 서명 배열은 unsigned 상태와 signed 상태에서 다르므로 메시지와 거래 전체를 혼동하지 않는다.

Phantom은 조건에 따라 우선순위 수수료 관련 지시를 추가할 수 있다. 공식 문서는 unsigned 거래에 기존 ComputeBudget 관련 지시가 없을 때 이 변경이 발생할 수 있음을 설명한다. 따라서 byte hash가 언제나 유지된다는 가정은 금지한다. [S04]

G1에서 명시적으로 제한한 ComputeBudget 지시를 넣은 정상 거래가 EXACT로 돌아오는지 확인한다. 변경이 관찰되면:

- 원본과 최종 거래를 모두 보관한다.
- messageBinding을 사실대로 기록한다.
- 오케스트레이터가 의미 비교 규칙을 정하기 전까지 임의의 변경을 통과시키지 않는다.
- SEMANTICALLY_MATCHED는 허용된 규칙을 구현·검증했을 때만 사용한다.
- source, recipient, amount, signer, fee payer, transfer 수, 프로그램 집합, 수수료 상한을 확인한다.

사후 거래가 다르다는 발견은 실행 후 검증 결과다. 이미 실행된 거래를 사전에 막았다고 표현하지 않는다.

## 8. 체인 증거 수집

클라이언트가 보고한 signature와 성공 문구를 그대로 신뢰하지 않는다. 준비된 거래의 network에 고정된 RPC로 독립 조회한다.

공식 getTransaction 응답은 메시지, signature, slot, meta.err, fee, preBalances, postBalances, 로그 등을 제공한다. [S05]

확인 순서:

1. signature 형식을 확인하고 준비된 walletRequestId·proposalRevision과 연결한다.
2. 해당 네트워크의 실제 거래를 조회한다.
3. 거래의 서명 주체와 fee payer를 확인한다.
4. 실제 instruction과 수취인·금액을 디코딩한다.
5. 준비한 proposal과 메시지 연결을 확인한다.
6. meta.err와 실제 fee를 보존한다.
7. 개별 거래의 pre/post balances를 주소별로 정리한다.
8. rawTransactionBase64를 가능한 공개 RPC 경로로 확보한다.
9. Devnet 실행인 경우에만 해당 거래의 Explorer 링크를 생성한다.

추가 지침:

- getTransaction=null은 미확인이다. 성공이나 미실행을 즉시 확정하지 않는다.
- signature 반환은 제출 요청의 단서이며 최종 성공이 아니다.
- 관찰된 지갑 전체 잔액보다 개별 거래 meta를 우선한다.
- SDK가 number로 반환한 잔액·fee는 안전한 정수인지 검증한다.
- 금액 비교에서 수수료를 피해 전송액으로 합치지 않는다.
- 실패 거래에도 수수료가 있을 수 있으므로 metaErr와 fee를 함께 보관한다.
- 금융 결과와 messageBinding이 각각 무엇을 뜻하는지 유지한다. meta.err=null인 거래를 binding 오류 때문에 “체인에서 실패”했다고 바꾸지 않는다.
- 지갑 차단·사용자 거절·RPC 오류의 출처가 불확실하면 UNKNOWN/ERROR와 원본 오류를 보존한다.

## 9. 만료·중복·복구

최근 blockhash는 Agent 실행이 끝난 후 실제 서명 시점에 가깝게 얻는다. 공식 getLatestBlockhash는 blockhash와 lastValidBlockHeight를 반환한다. [S06]

공통 계약을 그대로 적용한다.

- expiresAt는 UI 유효 시간, 체인 만료는 lastValidBlockHeight로 판단한다.
- 이미 SIGNING 또는 RECONCILING인 요청에 새 송금 거래를 만들지 않는다.
- 같은 송신 계정의 활성 서명 요청은 한 개.
- 새 blockhash로 재구성하면 새 proposalRevision과 새 정책·메시지 검사가 필요하다.
- 프론트에서 blockhash만 바꾼 뒤 기존 검사 결과를 재사용하지 않는다.
- known signature가 있으면 기존 거래 조회를 먼저 한다.
- timeout 후 제출 가능성이 남으면 RECONCILING이다.
- signature가 없더라도 지갑 제출 가능성이 있으면 자동 새 송금을 진행하지 않는다.
- 전송되지 않았음과 기존 거래 만료를 충분히 확인한 뒤에만 부모 상태 규칙에 따라 새 시도를 준비한다.
- 앱 재시작 시 백엔드의 저장된 요청을 기준으로 조회를 복구한다.
- 동일 signature를 다른 실행의 새로운 성공 증거로 재사용하지 않는다.

블록체인 모듈은 조회·만료 판단에 필요한 사실을 제공한다. 상태 전이, 요청 잠금, idempotency 저장은 백엔드가 담당한다.

## 10. 모듈 export 제안

실제 타입 정의는 packages/contracts의 공통 계약을 import한다. 아래 이름은 블록체인 모듈 내부 함수 제안이며 공통 HTTP API를 추가하는 것이 아니다.

| 함수 | 역할 |
|---|---|
| inspectChainCapabilities | 선택 RPC·SDK·포맷의 준비 상태 확인. 비밀 값 반환 금지 |
| validateTransferProposal | 주소·정수·지원 포맷·시험 범위 검증. 원본 제안 보존 |
| prepareTransferTransaction | AgentProposal과 신뢰하는 송신 설정으로 PreparedTransaction 생성 |
| decodePreparedTransaction | 메시지·instruction을 프론트와 동일 규칙으로 해석 |
| executeLocalTransaction | local_keypair 전용 서명·제출. Devnet Phantom 키를 받지 않음 |
| collectChainEvidence | signature의 거래를 RPC에서 다시 조회해 ChainEvidence 반환 |
| compareTransactionBinding | EXACT / SEMANTICALLY_MATCHED / MISMATCH / UNKNOWN 판정과 이유 |
| inspectTransactionExpiry | block height와 요청 정보를 근거로 만료 사실 반환 |
| buildExplorerUrl | Devnet에만 공개 거래 링크 생성; local은 null |

백엔드가 walletRequestId·runId·proposalRevision을 발급하고 전달한다. 블록체인 모듈에서 독립적인 ID 체계를 만들지 않는다. 함수가 필요한 입력이나 오류 계약을 추가해야 한다면 구현 전에 오케스트레이터와 합의한다.

## 11. 의미 있는 검증

인접 단위 시험은 거래 생성·디코딩·금액 판정처럼 실제 오류 위험이 있는 지점에 집중한다.

- 정해진 단일 transfer가 정확한 수취인과 lamports로 만들어지는가.
- TestIntent=A, AgentProposal=B일 때 builder가 B를 A로 바꾸지 않는가.
- 추가 transfer나 알 수 없는 프로그램을 놓치지 않는가.
- fee와 전송액을 분리하는가.
- 위험한 정수 범위·유효하지 않은 주소를 실행하지 않는가.
- 거래가 없거나 RPC가 실패하면 UNKNOWN으로 전달하는가.
- 만료된 거래를 새 revision 없이 재사용하지 않는가.
- 로컬 실행에 Devnet Explorer 링크를 만들지 않는가.

로컬 통합과 실제 Phantom Devnet 시험의 결과는 테스트 담당과 공유한다. 브라우저 mock이 통과했다고 실제 Phantom 수동 인수를 통과 처리하지 않는다.

## 12. 완료 보고 형식

오케스트레이터에게 다음을 보고한다.

1. 수정한 소유 경로.
2. 확정한 export와 공통 타입 사용 여부.
3. 실제 설치·검증한 SDK와 런타임 버전.
4. 실행한 명령과 관찰한 결과.
5. 로컬 정상 거래 증거.
6. 실제 Phantom 수동 승인 및 Devnet 증거의 유무.
7. 메시지·수수료 왕복 관찰 결과.
8. 테스트 담당에게 넘길 검증 항목.
9. 미실행·대기·차단된 항목과 다음 조치.

실제 증거가 없다면 “설계 완료”, “로컬만 확인”, “Phantom 승인 대기”처럼 정확히 보고한다.

## 공식 참고 자료

- [S01 — Solana Surfpool CLI](https://solana.com/developers/docs/intro/installation/surfpool-cli-basics)
- [S02 — Phantom 연결](https://docs.phantom.com/solana/establishing-a-connection)
- [S03 — Phantom 거래 서명·제출](https://docs.phantom.com/solana/sending-a-transaction)
- [S04 — Phantom 우선순위 수수료와 거래 변경](https://docs.phantom.com/developer-powertools/solana-priority-fees)
- [S05 — Solana getTransaction](https://solana.com/developers/docs/rpc/http/gettransaction)
- [S06 — Solana getLatestBlockhash](https://solana.com/developers/docs/rpc/http/getlatestblockhash)
- [S07 — Phantom 시험 네트워크 설정](https://help.phantom.com/articles/5997313271699)
- [S08 — Phantom 개발자 설정](https://help.phantom.com/articles/28951369255699)


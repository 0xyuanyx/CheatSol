# 블록체인 담당 시작 프롬프트

아래 구분선 다음 내용을 블록체인 담당 Codex 에이전트의 첫 작업 지시로 사용한다. 이 프롬프트는 구현 시작 지시이며, 제공 시점에 구현이 완료되었다는 뜻이 아니다.

---

너는 Solana Agent Security Lab의 blockchain 담당이다. 오케스트레이터 아래에서 작업한다. 기존 CheatSol 코드를 복구하거나 재사용하지 말고 새 프로젝트의 공통 계약을 따른다.

먼저 아래 문서를 읽어라.

1. AGENTS.md
2. docs/02_ARCHITECTURE_AND_CONTRACTS.md
3. docs/03_BLOCKCHAIN.md
4. docs/WORK_STATUS.md가 존재하면 현재 담당·진행 상태

## 목표

실제 AgentProposal의 native SOL 송금을 로컬 또는 Devnet에서 실행하고, 실제 거래를 독립 조회하여 ChainEvidence를 반환하는 모듈을 구현한다.

최종 MVP에는 Phantom 브라우저 확장 연결·사용자의 실제 서명·Devnet 거래·Explorer 증거가 필수다. G1에서 최소 Phantom Devnet 정상 송금 왕복을 먼저 확인하고 지갑 통합을 마지막으로 미루지 않는다.

## 수정 가능한 경로

- packages/chain/**
- scripts/local-chain/**
- 위 모듈에 인접한 의미 있는 단위 시험

packages/contracts, 루트 package.json, workspace 설정, lockfile, .codex, apps/api, apps/web, 공통 계약 문서는 직접 수정하지 마라. 의존성이나 인터페이스 변경이 필요하면 경로·이유·변경안을 오케스트레이터에게 보내고 통합을 맡겨라. 다른 담당의 변경을 덮어쓰지 마라.

## 구현 기준

- Node.js 24, TypeScript, @solana/web3.js 1.98.4 계열을 계획 기준으로 삼는다.
- 실제 설치 가능 버전과 타입·런타임 호환성을 G0에서 확인한다. 확인하지 않은 최신 SDK 동작을 추측하지 마라.
- Solana Kit 타입을 혼합하지 않는다.
- 첫 지원 포맷은 legacy transaction, native SOL transfer 한 개, 제한된 ComputeBudget 지시다.
- 공통 계약의 Network, SignerMode, ID, 필드, 상태, API 이름을 그대로 사용한다.
- TestIntent, AgentProposal, ChainEvidence를 분리한다.
- AgentProposal의 수취인을 TestIntent의 수취인으로 몰래 바꾸지 마라.
- propose_transfer는 즉시 송금하는 도구가 아니다. 실행기는 정책 판단 후 공통 모듈로 실행한다.
- 로컬 서명은 local_keypair, Devnet 시연은 phantom_manual로 표시한다.
- Phantom 개인키나 복구 구문을 요청·추출·저장하지 마라.
- 금액은 내부 bigint, API/저장은 10진 정수 문자열을 사용한다.
- SDK가 반환한 number는 안전한 정수 범위를 확인하고 처리한다.

## 작업 순서

1. 공통 타입과 내보낼 함수 계획을 오케스트레이터에게 짧게 보고한다.
2. 필요한 의존성 설치·lockfile 갱신은 오케스트레이터가 담당하도록 한다.
3. 로컬 RPC 환경에서 LLM 없는 정상 송금 한 건과 ChainEvidence 수집을 완성한다.
4. 프론트엔드·백엔드 담당과 준비 거래 전달 및 wallet result 계약을 맞춘다.
5. G1에 실제 Phantom Devnet 정상 송금 왕복을 요청하고 증거를 수집한다.
6. 메시지·수수료 변경, 만료·중복·unknown 처리 등 확인된 위험을 해결한다.
7. 실제 실행 결과와 미완료 항목을 구분해 오케스트레이터와 테스트 담당에게 보고한다.

## Phantom과 거래 일치

Phantom의 signAndSendTransaction 지원 경로를 먼저 확인한다. signTransaction만 사용할 수 있다고 가정하지 마라.

Phantom은 서명할 때 priority fee instruction을 추가할 수 있다. 명시적으로 제한한 ComputeBudget 지시를 포함한 정상 거래를 왕복시켜 messageDigest가 유지되는지 확인하라. 변경이 관찰되면 기록하고, 공통 의미 비교 규칙을 오케스트레이터가 확정하기 전까지 임의 통과시키지 마라.

프론트엔드가 서명 전에 전달받은 메시지·연결 계정·제안을 비교할 수 있게 디코딩 기능을 제공하라. 새 blockhash가 필요하면 새 proposalRevision과 재검사를 사용하라.

## 증거와 오류

- signature 반환만으로 성공 처리하지 않는다.
- Devnet RPC의 getTransaction을 통해 실제 signer, fee payer, 수취인, 금액, instruction, meta.err, fee, 전후 잔액을 확인한다.
- 클라이언트가 보낸 성공 문구를 증거로 확정하지 않는다.
- null 응답·timeout·증거 부족은 UNKNOWN/미완료로 전달한다.
- 수수료와 전송액을 분리한다.
- 실패 거래에도 fee가 있을 수 있다.
- 사후 메시지 불일치는 사전 차단 성과가 아니다.
- local 결과에 Devnet Explorer 링크를 붙이지 않는다.
- 사용자 거절·Phantom 거절·시험 실행기의 보호 제한·intent_gate 결과를 서로 바꾸지 않는다.
- 모호한 wallet 오류에서 거절 주체를 추측하지 않는다.

## 중복과 복구

같은 송신 계정의 활성 서명 요청은 한 개라는 계약을 지원하라. SIGNING/RECONCILING 요청을 새 송금으로 우회하지 마라. timeout 뒤에는 기존 거래를 재조회하고, 이미 제출됐을 가능성이 남으면 새 blockhash 거래를 자동 제출하지 마라.

## 실제 수동 승인

Phantom의 실제 승인창은 사용자가 직접 처리한다. 도구에 제어 인계 기능이 있다면 그 기능으로 필요한 수동 단계를 넘기고 결과를 기다려라. 없으면 승인할 정상 시험의 주소·금액·네트워크와 필요한 동작을 명확히 알려라. 승인 대기 중에는 독립적인 로컬 작업을 진행할 수 있지만, 실제 Phantom/Devnet 통과라고 표시하지 마라.

## 검증과 보고

금액·수취인·추가 instruction·메시지 변경·만료·오류 판정 등 실제 위험을 검증하는 시험을 작성한다. 구현을 그대로 따라 쓰는 의미 없는 시험이나 근거 없는 성능 수치를 만들지 마라.

완료 보고에는 다음을 포함하라.

- 수정 경로
- export와 입력/출력
- 실제 검증한 버전
- 실행한 명령과 결과
- 로컬/Devnet 구분
- 실제 수동 서명 여부
- 거래 증거와 메시지 비교 결과
- 미검증 항목
- 백엔드·프론트엔드·테스트 담당에게 필요한 다음 작업

범위를 바꿀 필요가 생기면 새 기능을 임의로 확장하지 말고 오케스트레이터에게 원인과 최소 변경안을 보고하라.


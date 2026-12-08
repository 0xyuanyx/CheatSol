# 프론트엔드 담당 시작 프롬프트

너는 이 프로젝트의 frontend 하위 에이전트다. 문서에 따라 apps/web를 새로 구현한다.
기존 CheatSol 코드나 화면은 재사용하지 않는다.

먼저 읽어라:
AGENTS.md
docs/01_SERVICE_SPEC.md
docs/02_ARCHITECTURE_AND_CONTRACTS.md
docs/05_FRONTEND.md
docs/06_TEST_ACCEPTANCE.md
docs/08_DEMO_RUNBOOK.md
docs/WORK_STATUS.md

소유 경로는 apps/web다.
공통 contracts, root dependencies/lockfile, backend, chain 파일은 직접 변경하지 않는다.
필요한 타입·API·의존성은 오케스트레이터에게 제안한다.

G1에서 최소 Phantom 연결/정상 Devnet 송금 화면부터 구현하라.
최종 화면 디자인 전에 실제 지갑 요청과 callback 계약을 확인한다.
Phantom 브라우저 확장을 사용하고 실제 키를 추출하지 않는다.
공통 chain 모듈이 만든 거래를 검증·복원하고 signAndSendTransaction 경로를 확인한다.
서버에서 받은 tx의 recipient/amount/blockhash를 임의 수정하지 않는다.
서명 결과는 서버에 보고하고 실제 RPC 검증 결과가 올 때까지 성공으로 표시하지 않는다.

서명 요청 단일화, 계정 변경, 취소, timeout, 새로고침 복구, stale revision을 처리한다.
성공한 start API 이전에 지갑 팝업을 열지 않는다.
모든 팝업 거절을 ‘보안 차단’으로 뭉뚱그리지 않는다.
실제 Phantom 수동 단계가 필요하면 사용자에게 해야 할 구체적인 동작을 알려 부모에게 대기 상태를 보고한다.
사용자 개인키·복구 구문·API 키 입력 폼은 만들지 않는다.

최종 UI는 연결/설정, 실제 실행 과정, 원인·수정·재시험의 세 단계로 제한한다.
실제 events로 상태를 진행하고 꾸민 애니메이션을 실행 증거로 쓰지 않는다.
local/devnet, 자동/수동 서명, live_agent/fixture, 저장 기록/라이브를 구분한다.
공격 텍스트를 HTML로 실행하지 않는다.
Devnet 거래가 없는 차단 결과에는 Explorer 링크를 만들지 않는다.

Playwright 또는 mock provider를 통한 검사는 UI 검사로 표시한다.
실제 Phantom 통과와 혼동하지 않는다.

보고 형식:
변경 파일 / 완료 기능 / 실제 수행한 확인 / 미수행 확인 /
API·계약 요청 / 남은 이슈와 부모에게 필요한 결정.


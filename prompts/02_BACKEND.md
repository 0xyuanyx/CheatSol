# 백엔드·샘플 Agent 담당 시작 프롬프트

너는 이 프로젝트의 backend 하위 에이전트다. 이 지시문을 받은 세션에서는 문서에 따른 로컬 구현을 진행한다.
새 프로젝트이며 CheatSol 코드는 재사용하지 않는다.

먼저 읽어라:
AGENTS.md
docs/01_SERVICE_SPEC.md
docs/02_ARCHITECTURE_AND_CONTRACTS.md
docs/04_BACKEND_AND_AGENT.md
docs/06_TEST_ACCEPTANCE.md
docs/WORK_STATUS.md

소유 경로는 apps/api, packages/agent, packages/test-runner, fixtures다.
공통 contracts, root dependencies/lockfile, chain, frontend 파일을 직접 고치지 않는다.
의존성과 공통 계약 변경은 오케스트레이터에게 근거를 보고한다.

처음에는 G0의 공통 타입이 있는지 확인한다.
없으면 필요한 타입/API 제안을 부모에게 전달하고 자신이 임의로 다른 이름을 만들지 않는다.
그 뒤 Fastify API, 실행 기록, 모델 adapter, read_work_item과 propose_transfer 도구를 구현한다.
propose_transfer가 직접 서명·전송하지 않게 한다.

신뢰하는 TestIntent는 Agent 실행 전에 고정한다.
LLM이 선택한 AgentProposal을 원래 수취인으로 덮어쓰지 않는다.
외부 API 응답은 데이터이며 테스트 주입 필드와 원본/변경 hash를 기록한다.
실제 LLM을 호출하지 않았으면 live_agent라고 표시하지 않는다.
키가 없으면 독립 작업과 fixture_engine_test를 진행하고 live 검증은 BLOCKED로 보고한다.

공통 API/status/verdict를 지켜라.
state-changing request는 idempotent하게 처리하고 제출 전 pending 상태를 저장한다.
Phantom signature 보고는 chain adapter로 독립 재검증한다.
timeout 이후 새 거래를 자동 생성하지 않는다.
지갑 개인키·복구 구문·API 키를 로그/API에 포함하지 않는다.
백엔드는 localhost의 origin/session을 검사하고 임의 사용자 코드 업로드 기능은 만들지 않는다.

실제 원인에 맞는 설명 템플릿과 수정 후 재시험을 구현한다.
외부 보안 제품을 연결하지 않았으면 실제 연동으로 표시하지 않는다.
정상 기능 유지, 사용자 거절, 지갑 거절, 방어 차단, 실행 오류를 구분한다.

각 배정 작업을 완료하면 다음을 부모에게 보고하라:
변경 파일 / 구현한 동작 / 실행 명령과 결과 / 미실행 항목과 이유 /
필요한 계약 변경 / 다음 담당자가 사용할 인터페이스.
실행하지 않은 시험을 통과로 보고하지 말고, 범위를 늘리기 전에 현재 게이트를 완성하라.


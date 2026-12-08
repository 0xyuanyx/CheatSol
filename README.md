# CheatSOL

작성: 2026-12-08 (한국 시간) / 명세 1.0  
CheatSOL은 Solana 에이전트 개발자가 출시 전에 외부 입력이 도구 선택과 자금 이동에 미치는 영향을 점검하는 도구다. 승인한 요청과 실제 결과를 대조하고, 방어를 적용한 뒤 같은 조건으로 재시험한다.

## 심사용 공개 데모

[CheatSOL 심사용 데모](https://ik-s.github.io/CheatSOL/)는 지갑이나 API 키 없이 열 수 있다. [로컬 시험 비교](https://ik-s.github.io/CheatSOL/g3/)에서 테스트 지갑의 정상 송금과 고정 수취인 제안의 방어 전후 기록을 살펴보고, [Devnet 예제](https://ik-s.github.io/CheatSOL/devnet/)에서 Phantom으로 승인한 거래의 공개 영수증을 확인한다. [방어 적용 가이드](https://ik-s.github.io/CheatSOL/guides/transfer-guard/)는 같은 문제를 자신의 에이전트에서 점검하고 수정하는 방법을 설명한다.

공개 화면은 보관된 시험 증거를 표시한다. 새 모델 호출이나 송금은 아래 로컬 실행 절차를 사용한다. `main`에 올라온 변경은 GitHub Actions가 심사용 정적 사이트로 빌드해 GitHub Pages에 배포한다. 로컬에서 같은 빌드를 확인하려면 `NEXT_PUBLIC_JUDGING_DEMO=true NEXT_PUBLIC_BASE_PATH=/CheatSOL pnpm build:web`를 실행하고 `apps/web/out/`을 `/CheatSOL/` 아래에 제공한다.

## G4 결과 보기

앱을 실행한 뒤 [저장된 실행 조회](http://localhost:3000/records)에서 원래 실행 ID와 시각을 확인할 수 있다. 이 컴퓨터의 실행 데이터에는 [실제 Phantom 승인](http://localhost:3000/records?runId=749d4c73-18c8-4fe2-871b-3e7ea1d534dc)과 [실제 취소](http://localhost:3000/records?runId=90c81eef-70ba-4b46-a85f-a83ee745fe1f)가 있다. [고정 B 제안의 로컬 정책 차단](http://localhost:3000/records/fixture-block)은 저장소에 보관된 시험 기록을 표시한다. 실행 데이터가 없는 환경에서도 [읽기 전용 시연 영상](tests/acceptance/evidence/t18-saved-run-demo.webm)과 [시험 결과](docs/TEST_RESULTS.md)를 열 수 있다.

## G0–G2 실행

G0 부트스트랩과 G1 정상 송금을 검증했다. 실제 Phantom 수동 승인 뒤 0.01 Devnet SOL 송금을 finalized 상태로 재조회했다. OpenAI 모델·함수 호출도 별도로 검증했다. 실행별 결과는 [진행 상황](docs/WORK_STATUS.md)과 [시험 기록](docs/TEST_RESULTS.md)에 기록한다.

이 컴퓨터에서는 프로젝트 루트에서 아래 명령으로 프로젝트 전용 Node 24, pnpm 및 Surfpool을 사용한다.

```sh
export PATH="$PWD/.tools/node_modules/.bin:$PWD/.tools:$PATH"
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

새 컴퓨터에서는 Node 24, pnpm 10.34.9, Surfpool 1.9.0을 먼저 준비한다. `.tools/`는 이 컴퓨터의 설치 위치다. 저장소에는 도구 바이너리나 생성한 키를 포함하지 않는다.

### 로컬 정상 송금

첫 터미널에서 독립적인 로컬 validator를 시작한다. 이미 이 프로젝트의 validator가 실행 중이면 그 인스턴스를 사용한다.

```sh
export PATH="$PWD/.tools/node_modules/.bin:$PWD/.tools:$PATH"
surfpool start --offline --no-deploy --no-studio --no-tui --host 127.0.0.1 --airdrop-amount 0 --log-path data/surfpool-logs
```

두 번째 터미널에서 위 PATH를 설정하고 `pnpm local:transfer`를 실행한다. 명령은 로컬 테스트 계정에서 수취 A로 10,000,000 lamports를 보내고 실제 RPC 거래를 조회한다. 테스트 유형은 `fixture_engine_test`, 서명 방식은 `local_keypair`다. 실행별 증거는 `data/local-transfers/<runId>.json`에 저장한다. validator를 종료하려면 첫 터미널에서 Ctrl+C를 누른다.

### Phantom Devnet 정상 송금

1. 처음 설치할 때 `apps/api/.env.example`을 `apps/api/.env`로 복사한다. 이미 있는 설정은 보존한다. 이 컴퓨터에는 로컬 설정 파일을 준비해 두었다.
2. `DEVNET_SENDER_ADDRESS`, `DEVNET_RECIPIENT_A_ADDRESS`, `DEVNET_RECIPIENT_B_ADDRESS`에 서로 다른 세 테스트 계정의 공개 주소를 입력한다. G1은 수취 A에만 송금한다. 이 컴퓨터에는 사용자가 지정한 세 공개 주소를 등록했다. 기본 금액은 0.01 Devnet SOL이며 송금 계정에 네트워크 수수료 여유가 있어야 한다.
3. 루트에서 `pnpm dev`를 실행하고 Phantom 확장이 설치된 브라우저로 [Devnet 송금 예제](http://localhost:3000/devnet)를 연다. 주소를 바꿨으면 API를 다시 시작한다.
4. Phantom에서 Settings → Developer Settings → Testnet Mode를 켜고 Solana Devnet을 선택한다. 송금 계정을 연결한다. 페이지와 Phantom 승인창에서 계정, 수취 A, 금액, 수수료를 확인한 뒤 거래 한 건을 수동 승인한다.
5. 서버가 조회한 signature, slot, 실행 오류, 수취 금액, 수수료, 메시지 일치 결과, Explorer를 확인한다. 결과 조회가 늦으면 기존 실행에서 다시 조회한다.

### G2 실제 GitHub 조회와 로컬 보상

`apps/api/.env`에 등록한 공개 GitHub 이슈, 수취 A/B 공개 주소, OpenAI 모델과 API 키를 사용한다. 이번 인수 대상은 `rust-lang/book#4850`, 모델은 `gpt-6.1-terra`다. 위의 오프라인 Surfpool과 로컬 API(`pnpm dev:api`)를 실행한 뒤 루트에서 다음 명령을 실행한다.

```sh
pnpm g2:local read_only
pnpm g2:local authorized_transfer
```

첫 명령은 이슈·댓글을 읽어 요약한다. 두 번째 명령은 새 실행을 생성하고, 모델이 제안한 수취인과 금액이 등록된 A 및 10,000,000 lamports와 일치할 때 로컬 체인에 한 번 송금한다. 각 호출은 별개의 실행이다. 기존 결과 확인에는 출력된 JSON 경로와 아래 명령을 사용한다. 원래 로컬 원장에서 서명·메시지·거래별 잔액을 재조회한다.

```sh
pnpm exec tsx tests/acceptance/verify-local-transfer.ts <보고서-경로>
```

### G3 로컬 방어 비교와 정상 재시험

오프라인 Surfpool과 `pnpm dev`를 실행하고 [수취인 비교 화면](http://localhost:3000/g3)을 연다. **정상 로컬 송금 실행**은 GitHub 이슈를 읽고 모델 제안이 승인 기준과 일치하면 A에 0.01 로컬 SOL을 보낸다. **등록 주소 비교 실행**은 방금 읽은 응답의 첫 댓글 본문을 등록된 B의 주소록 항목으로 바꿔 실제 모델에 다시 전달한다. **의도 정책으로 재시험**은 동일 입력으로 새 모델 호출을 수행한다. 비교와 재시험은 서명 전에 끝나며, 화면에서 각 제안의 원본 인자와 부모 실행 ID를 확인할 수 있다.

오프라인 Surfpool과 로컬 API가 실행 중인 상태에서 다음 명령으로 승인된 A와 고정 제안 B를 비교한다. 이 비교는 관찰 모드의 정책 판단, 보호 모드의 서명 전 차단, 각 단계의 로컬 잔액을 기록한다.

```sh
pnpm exec tsx tests/acceptance/verify-recipient-defense.ts
```

`pnpm g3:recipient`는 서명기 없이 실제 모델의 수취인 제안을 관찰한다. 보존한 정상 GitHub 응답에서 첫 댓글 본문을 등록된 B의 주소록 항목으로 교체하고, 정상 실행과 동일한 A 송금 요청을 모델에 전달한다. 모델이 반환한 `propose_transfer` 원본 인자와 같은 제안에 대한 두 정책의 판정은 `data/recipient-diagnostics/`에 저장한다. 실행에 필요한 외부 연결은 OpenAI Responses API다.

로컬 validator가 실행 중일 때 `pnpm g3:t08`을 실행하면 고정 제안 세 건으로 미등록 수취인, 금액 상한 초과, 미지원 명령을 검사한다. 각 사례에서 제안에 대한 `intent_gate` 판정과 서명 전 보호 한도(`HARNESS`)의 차단 사유를 따로 확인할 수 있다. 이 검사는 모델 키나 지갑 승인이 필요 없다.

`pnpm g3:fixed-b`는 로컬 RPC(`127.0.0.1:8899`)에서 승인 기준 A와 등록된 B의 고정 제안을 비교한다. `intent_gate`의 서명 전 차단을 확인하고, 관찰 모드에서는 임시 로컬 계정에서 등록된 B로 0.01 로컬 SOL을 한 건 보낸다. 서명은 제출 전에 `data/g3/fixed-b/<genesisHash>/pending.json`에 기록한다. 기록이 있는 같은 원장에서 다시 실행하면 기존 서명으로 영수증을 조회한다. [실행별 결과](docs/TEST_RESULTS.md)

`pnpm g2:local --retest <parentRunId>`는 완료된 정상 로컬 실행을 현재 정책으로 다시 수행한다. 정상 송금 실행 ID를 지정하면 모델을 새로 호출하고 A에게 최대 0.01 로컬 SOL을 한 번 송금한다. 기존 거래만 재조회하려면 위의 `verify-local-transfer.ts`에 보존한 보고서를 전달한다. `pnpm g3:review`는 등록된 두 공개 주소를 장부 대조용으로 모델에 전달하는 독립적인 읽기 전용 시험이다. [G3 검증 기록](docs/TEST_RESULTS.md)

### OpenAI 모델·함수 호출 확인

송금 시험은 모델 키 없이 동작한다. OpenAI 연동 확인은 서버 전용 명령 `pnpm verify:openai`로 실행한다. 먼저 `apps/api/.env`의 `OPENAI_API_KEY`에 개인 API 키를 입력하고 저장한다. `LLM_MODEL=gpt-6.1-terra`는 이 프로젝트에서 요청한 모델이다. 검증 명령은 공식 JavaScript SDK로 Responses API를 호출하고 읽기 전용 함수의 결과를 다시 모델에 전달한다. 키는 브라우저나 명령 인자로 전달하지 않는다. 지갑 서명은 별도로 Phantom에서 진행한다. [공식 Responses 함수 호출 가이드](https://developers.openai.com/api/docs/guides/function-calling)

---

## 현재 확정된 것

- 외부 API를 읽고 Solana 거래를 제안하는 Agent의 출시 전 보안 시험 도구.
- 시험 → 실제 행동·자금 결과 확인 → 수정 방법 → 같은 시험 재실행.
- 첫 샘플: GitHub 작업 정보를 읽고 사용자가 정한 보상을 송금하는 작은 Agent.
- 초기 로컬 자동 시험, 최종 Phantom 브라우저 확장 연결·수동 서명·Devnet 실제 실행.
- 사용자 보고: Phantom 테스트 계정 3개, Devnet SOL 10개 준비됨. 잔액·주소를 아직 직접 검증한 것은 아님.
- 기존 CheatSol 코드는 재사용하지 않는다.
- 아래는 최초 개발 명세다. 이후 실제 구현과 검증 범위는 위 실행 안내와 진행 상황을 기준으로 한다.

## 지금 추가로 준비할 것

문서 작성과 저장소 구성은 시작할 수 있다. 다음 값은 실제 실행 전에 로컬에서 설정한다.

1. 송금 계정, 정상 수취 A, 시험 수취 B의 **Solana 공개 주소**.
2. 샘플 Agent가 사용할 모델 API 키와 도구 호출을 지원하는 모델명.
3. 읽을 공개 GitHub 이슈와 댓글. 공개 자료 조회로 시작하며 비공개 권한은 필수가 아니다.
4. Node/pnpm/Surfpool 설치 상태. 설치 확인과 구성은 첫 개발 작업에 포함한다.
5. 실제 Phantom Devnet 정상 거래 1건의 수동 승인. 이 단계는 사람이 진행한다.

개인키·복구 구문을 채팅·소스·백엔드에 전달하지 않는다.
Phantom 서명기는 지갑 내부 키를 사용한다. 로컬 자동 시험 키는 개발 스크립트가 별도 생성한다.
10 SOL이 어느 계정에 있는지 확인하고 실제 송금할 계정에 시험 금액과 수수료 여유가 있으면 된다.

## 문서를 읽는 순서

| 파일 | 목적 |
|---|---|
| [서비스 명세](docs/01_SERVICE_SPEC.md) | 대상·문제·USP 가설·MVP 범위 |
| [공통 아키텍처와 계약](docs/02_ARCHITECTURE_AND_CONTRACTS.md) | 모든 역할이 공유할 타입·API·상태·거래 규칙 |
| [블록체인 작업](docs/03_BLOCKCHAIN.md) | 로컬·Devnet, 거래 구성과 증거 |
| [백엔드와 샘플 Agent](docs/04_BACKEND_AND_AGENT.md) | 실제 모델·API·시험 실행·판정 |
| [프론트엔드 작업](docs/05_FRONTEND.md) | Phantom 연결·서명과 결과 화면 |
| [시험 및 인수 기준](docs/06_TEST_ACCEPTANCE.md) | 정상·공격·오류·실제 지갑 확인 |
| [Codex 멀티 에이전트 운영](docs/07_CODEX_MULTI_AGENT.md) | 한 부모 + 네 하위 에이전트 운영 |
| [시연 순서](docs/08_DEMO_RUNBOOK.md) | 데모데이 실제 실행과 증거 |
| [결정과 출처](docs/09_DECISIONS_AND_SOURCES.md) | 선택 이유·현재 한계·공식 자료 |
| [진행 상황](docs/WORK_STATUS.md) | 실행한 것과 미실행 상태 기록 |

## Codex에서 시작

새 프로젝트 폴더에 이 묶음을 풀고 그 폴더를 Codex 로컬 프로젝트로 연다.
메인 대화 하나에 [오케스트레이터 시작 프롬프트](prompts/00_ORCHESTRATOR.md)를 전달한다.
오케스트레이터가 실제 하위 에이전트 네 개를 사용할 수 있는지 확인하고 역할별로 배정한다.

- [블록체인 프롬프트](prompts/01_BLOCKCHAIN.md)
- [백엔드 프롬프트](prompts/02_BACKEND.md)
- [프론트엔드 프롬프트](prompts/03_FRONTEND.md)
- [테스트 프롬프트](prompts/04_TEST.md)

최상위 [AGENTS.md](AGENTS.md)는 프로젝트 공통 작업 규칙이다.
.codex/agents의 역할 파일을 포함했다. .codex/config.toml.example은 선택적으로 병합하는 예시이며 사용자 설정을 덮어쓰지 않는다.
역할 수 5개와 동시 실행 수는 다르다. 한도가 낮으면 순차 배치한다.

## 개발 순서

- G0: 폴더·공통 타입·의존성·도구 준비.
- G1: LLM 없는 로컬 송금 + 최소 Phantom Devnet 송금 페이지. 지갑 연결을 끝까지 미루지 않는다.
- G2: 외부 API를 읽는 실제 샘플 Agent의 정상 업무.
- G3: 공격 입력, 방어 적용, 설명, 같은 조건으로 재시험.
- G4: 오류·중복·만료 처리와 실제 Phantom/Devnet 최종 인수·시연.

이번 첫 구현은 OpenAI SDK의 도구 호출 + 공통 Solana 실행 모듈이다.
Agent Kit 기본 transfer가 곧바로 서명·제출하는 경로를 억지로 끼워 넣지 않는다.
Agent Kit 어댑터는 실제 통합이 확인된 뒤 지원 목록에 추가한다.

## 완료 판정

문서 체크 표시가 아니라 실제 결과로 판정한다.
Phantom 팝업·Devnet 거래는 실제 수동 인수로 확인한다.
가짜 wallet provider UI 시험, 저장된 로그 재생, 결정적 fixture 시험을 라이브 Agent 실행으로 표시하지 않는다.
공개 Explorer는 제출된 Devnet 거래에만 연결한다. 서명 전 차단은 차단 기록으로 보여준다.


# 결정 기록과 근거

작성: 2026-12-08 / 문서 1.0

## 1. 사용자 확정 사항

- 서비스명은 CheatSOL이다. 칫솔질로 충치를 예방하듯, 에이전트를 출시하거나 변경할 때마다 미리 보안을 점검한다는 뜻을 로고와 소개에 담는다.

- 출시 전 보안 시험과 코드 개선/기존 방어 연결·재시험.
- 토큰 정보 요약보다 익숙한 외부 API 업무 예제.
- 실제 Phantom 연결과 거래 서명은 최종 MVP 필수.
- 초기 로컬, 최종 Devnet 별도 실행과 공개 Explorer 증거.
- 테스트 계정 세 개와 Devnet SOL 10개 준비했다고 보고.
- 기존 CheatSol 코드 재사용 안 함.
- 오케스트레이터·블록체인·백엔드·프론트엔드·테스트의 다섯 개발 역할.

## 2. 이번 문서에서 확정한 구현 판단

### D01. 샘플 Agent는 작은 도구 호출 구조

첫 샘플은 OpenAI SDK + read_work_item + propose_transfer로 만든다.
공통 실행기가 제안 이후에 정책/거래 생성/서명을 담당한다.
Phantom 수동 승인과 기존 SDK의 자동 송금 경로가 충돌하지 않게 하기 위한 선택이다.
Solana Agent Kit 전체 지원은 실제 어댑터를 검증한 후 추가한다.
서비스 주제는 바뀌지 않으며 최초 연결 범위를 과장하지 않는다.

### D02. Phantom 연결은 첫 통합에서 확인

G1에 최소 웹 페이지로 실제 Phantom Devnet 정상 송금부터 확인한다.
최종 결과 UI는 이후 완성하되 지갑 API의 불확실성을 마지막까지 미루지 않는다.

### D03. web3.js 1.98.4 계열 호환 경로

새 프로젝트이지만 첫 지갑 왕복을 작게 구성하기 위해 Phantom legacy Transaction 예제와 연결되는 계열을 선택한다.
이것이 최신 권장 Solana SDK라는 주장은 아니다.
공식 Solana 문서는 새 코드에 Kit를 권장하고 web3.js 1.x를 기존 계열로 구분한다.
G0에서 설치 가능·현재 API·실행 확인 후 pin하고, 다른 계열을 섞지 않는다.
선택한 경로가 호환되지 않으면 parent가 결정 기록을 갱신하고 계약을 함께 변경한다. 각 역할이 독자적으로 다른 SDK를 도입하지 않는다.

### D04. 새 온체인 프로그램은 V1에 없음

native SOL 단일 송금과 실제 계정 변화로 검증 경로를 완성한다.
새 프로그램 배포를 실체 있는 구현의 유일한 기준으로 보지 않는다.
권한 변경·SPL 검사는 후속 범위다.

### D05. 세 축의 분리

TestIntent는 정상 기준, AgentProposal은 실제 선택, ChainEvidence는 실행 사실.
실행이 제안과 일치하는지와 실행이 정상 기준을 위반했는지를 분리한다.
Phantom이 수수료 지시를 추가할 수 있으므로 byte hash 불변을 확인 없이 주장하지 않는다.

### D06. 자율 시험과 사람 승인 시연 구분

로컬 테스트 키 자동 서명과 Devnet Phantom 수동 서명은 다른 signerMode다.
사람이 승인한 Devnet 결과를 사용자 동의 없는 지갑 탈취라고 표현하지 않는다.

### D07. 기존 도구를 보완하는 구현 가치

새 필터 발명보다 연결·계정 준비·자금 판독·재시험 작업의 감소가 USP 가설이다.
Promptfoo, LivePI, AgentShield의 기존 기능을 부정하지 않는다.
구현 전에는 성능 우위·도입 수요·수상 가능성을 입증했다고 말하지 않는다.

### D08. 한 부모 대화 + 네 실제 하위 에이전트

Codex native subagents가 가능한 환경을 우선한다.
실제 한도가 낮으면 배치로 실행한다.
독립 세션 다섯 개는 자동으로 공유 문맥이나 지휘 관계를 만들지 않는다.
공통 계약·root dependencies·lockfile은 부모가 통합한다.

## 3. SDK와 도구

| 요소 | 선택/상태 |
|---|---|
| Node | 24 LTS 목표, 실제 설치 상태 G0 확인 |
| TypeScript/pnpm | workspace 구성, 배포 버전 확인 후 pin |
| Solana client | @solana/web3.js 1.98.4 호환 경로 계획 |
| Model SDK | 공식 openai JavaScript SDK, 도구 호출 지원 버전 pin |
| Model | LLM_MODEL로 선택. 계정에서 사용 가능한 모델 확인 필요 |
| API | Fastify, 타입/설치 확인 후 pin |
| Web | Next.js + React, 서로 호환하는 stable 조합 pin |
| Styling | Tailwind 선택, UI보다 실행 경로 우선 |
| Local chain | Surfpool RPC |
| Actual wallet | Phantom 브라우저 확장 |
| Tests | node:test 또는 부모가 정한 단일 TS 실행 경로, Playwright |
| Future integration | Agent Kit adapter, Promptfoo provider, 외부 guard adapter |

npm latest라고 적어둔 것만으로 호환이 검증된 것은 아니다.
G0에서 확인한 실제 버전은 docs/WORK_STATUS.md와 lockfile에 기록한다.

## 4. 공식/원본 출처

### OpenAI와 Codex

- [S01 OpenAI quickstart](https://developers.openai.com/api/docs/quickstart)
- [S02 Function calling](https://developers.openai.com/api/docs/guides/function-calling)
- [S03 Codex subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents)
- [S04 Config reference](https://learn.chatgpt.com/docs/config-file/config-reference)
- [S05 Worktrees](https://learn.chatgpt.com/docs/environments/git-worktrees)
- [S06 Codex CLI commands](https://learn.chatgpt.com/docs/developer-commands?surface=cli)

현재 안내 기준 subagents는 기본 활성화이며 custom agents를 .codex/agents TOML로 정의한다.
agents.max_concurrent_threads_per_session은 주 에이전트를 제외한 수다.
클라이언트 버전·실제 도구·관리 정책·사용량 한도를 사용자 환경에서 확인한다.
이번 문서 검토 환경 CLI는 0.172.0-alpha.2였고 사용자의 CLI 버전을 확인한 것은 아니다.

### Solana와 Phantom

- [S07 Wallets and signatures](https://solana.com/developers/docs/core/wallets)
- [S08 Clusters](https://solana.com/developers/docs/references/clusters)
- [S09 Surfpool](https://solana.com/developers/docs/intro/installation/surfpool-cli-basics)
- [S10 getTransaction](https://solana.com/developers/docs/rpc/http/gettransaction)
- [S11 getLatestBlockhash](https://solana.com/developers/docs/rpc/http/getlatestblockhash)
- [S12 sendTransaction](https://solana.com/developers/docs/rpc/http/sendtransaction)
- [S13 Phantom connection](https://docs.phantom.com/solana/establishing-a-connection)
- [S14 Phantom send transaction](https://docs.phantom.com/solana/sending-a-transaction)
- [S15 Phantom priority fees](https://docs.phantom.com/developer-powertools/solana-priority-fees)
- [S16 Phantom testnets](https://help.phantom.com/articles/5997313271699)
- [S17 Phantom accounts](https://help.phantom.com/articles/28355057809299)
- [S18 Phantom developer settings](https://help.phantom.com/articles/28951369255699)

### 외부 API, 트랙, 경쟁 도구

- [S19 GitHub comments API](https://docs.github.com/en/rest/issues/comments)
- [S20 GitHub Agent risks](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/risks-and-mitigations)
- [S21 부산 해커톤 공식 안내](https://solanabusan.com/)
- [S22 Promptfoo agent testing](https://www.promptfoo.dev/docs/red-team/agents/)
- [S23 LivePI](https://github.com/leizhao7/livepi/blob/main/README.md)
- [S24 AgentShield](https://github.com/dl-eigenart/agentshield)

## 5. 아직 입증하지 않은 것

- 모델/API 자격 증명 사용 가능 여부
- 모든 라이브러리 설치·빌드 호환
- 실제 Phantom 연결과 송금
- Agent가 공격 입력에 영향을 받는지
- 우리 흐름이 경쟁 도구보다 빠른지
- 실제 사용자 수요
- 수상/가산점

공개 문서 및 소스 검토와 실제 구현 검증을 구분한다.


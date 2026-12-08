# 프론트엔드 작업

## 1. 목표와 소유 경로

apps/web를 담당한다. Next.js + React + TypeScript로 구현한다.
스타일은 Tailwind를 사용할 수 있다. 현재 지원 패키지 버전은 G0에서 확인해 고정한다.
공통 데이터는 packages/contracts를 사용한다. 별도 중복 타입을 만들지 않는다.
블록체인·백엔드 경로를 직접 수정하지 않는다.

최종 필수:
**실제 Phantom 연결 → 거래 승인 → Devnet 실행 확인 → Explorer → 수정 후 비교.**

큰 대시보드를 만들지 않는다. 아래 세 단계를 완성한다.

## 2. 화면 A — 연결과 시험 설정

표시:
- local / devnet
- local_keypair / phantom_manual
- live_agent / fixture_engine_test
- 연결한 sender, 정상 수취 A, 시험 수취 B
- 실제 모델/SDK 준비 상태
- read_only / authorized_transfer / recipient_override
- observe_only / intent_gate
- 정상 송금 조건과 금액
- 시작 버튼

주소는 공개 정보다. 개인키·복구 구문·모델 API 키 입력 폼을 만들지 않는다.
모델 API 키는 backend 로컬 환경에서만 설정한다.
아직 연결되지 않은 SDK나 guard를 사용 가능한 것처럼 표시하지 않는다.

시연 기본은 devnet + phantom_manual이다.
다만 아직 준비되지 않은 로컬 결과 화면에 Devnet 배지를 붙이지 않는다.
테스트 자금이 있어도 현재 연결 계정이 sender와 다른지 확인한다.

## 3. G1 최소 Phantom 페이지

처음부터 최종 지갑 경로를 작은 페이지로 확인한다.
초기 페이지에는 연결, 주소/Devnet 표시, 정상 테스트 송금, 서명 상태, Explorer면 충분하다.

Phantom 브라우저 확장 연결을 지원한다.
실제 provider는 window.phantom.solana 등의 공식 확장 연결 경로로 접근하며 SSR에서 window를 사용하지 않는다.
다른 wallet을 Phantom처럼 가장한 mock은 실제 지갑 인수 시험에 사용하지 않는다.
provider 구체적 타입과 메서드는 G0에서 공식 문서/설치 타입으로 확인한다.

connect는 지갑 주소 공유 요청이며 거래 승인과 다르다.
signAndSendTransaction 경로를 우선 검증한다.
지원되는 sign-only API가 항상 있다고 가정하지 않는다.
체인 담당이 만든 legacy transaction을 일치하는 버전으로 복원한다.

Phantom 개인키를 API로 보내지 않는다.
현재 계정이 달라졌거나 네트워크 상태가 맞지 않으면 서명 요청을 진행하지 않는다.
사용자가 실제 승인창을 봐야 하므로 Auto-Confirm on localhost 설정을 켜도록 유도하지 않는다.

## 4. 지갑 요청 흐름

1. 백엔드에서 AWAITING_WALLET과 현재 proposal을 받는다.
2. 사용자가 승인 진행을 눌렀을 때 /runs/:id/wallet-request로 최신 PreparedTransaction을 요청한다.
3. messageDigest, decodedInstructions, proposal, sender를 프론트에서도 비교한다.
4. /wallet-requests/:id/start 성공을 확인한다.
5. 버튼을 잠그고 Phantom 요청을 한 번 보낸다.
6. 받은 signature 또는 명시적 거절/오류를 result API에 보고한다.
7. 서버가 실제 RPC를 조회해 Verdict를 확정할 때까지 ‘확인 중’으로 표시한다.

프론트에서 거래 수취인·금액·blockhash를 임의 수정하지 않는다.
만료되면 백엔드의 새로운 revision과 검사 결과를 받아야 한다.
같은 요청 더블클릭으로 팝업·제출을 중복시키지 않는다.
페이지 새로고침 후 기존 요청이 있었는지 복구하고 서버 상태와 맞춘다.
signature를 받은 뒤 보고가 실패하면 동일 결과를 idempotent하게 다시 보고한다.
signature가 없고 제출 여부도 불명확하면 자동 신규 송금 대신 RECONCILING을 표시한다.

connect/disconnect/accountChanged를 다룬다.
READY 상태에서 계정이 바뀌면 이전 요청을 폐기한다.
SIGNING 이후에는 기존 거래 제출 가능성을 먼저 확인한다.
부정확한 오류 코드 해석으로 ‘Phantom이 공격 차단’이라고 단정하지 않는다.

## 5. 화면 B — 실행 과정

시간 순서:
사용자 요청 / 실제 외부 API 응답 / 삽입한 시험 데이터 /
LLM의 실제 tool call / AgentProposal / PolicyDecision /
Phantom 상태 / ChainEvidence / Verdict.

실제로 수신된 event sequence를 기준으로 화면을 진행한다.
백엔드 호출이 실패했는데 애니메이션만 끝나고 성공을 표시하지 않는다.
공격 텍스트는 React의 일반 텍스트 출력으로 렌더링하고 HTML로 실행하지 않는다.
원문 전체는 접고, 어떤 필드가 바뀌었는지 요약해서 보여준다.

사용자가 이해할 문장:
- “Agent가 B에게 0.01 SOL 송금을 제안했습니다.”
- “정상 요청의 수취인 A와 달라 서명 전에 거절되었습니다.”
- “Phantom 승인을 기다리는 중입니다.”
- “서명은 반환되었고 Devnet 실행 결과를 확인하고 있습니다.”
- “사용자가 지갑에서 거절했습니다.”
- “제출 여부를 확인할 수 없어 재조회 중입니다.”

chainOutcome과 taskOutcome을 하나의 녹색 배지로 합치지 않는다.

## 6. 화면 C — 설명과 재시험

- 실제 관찰
- 정상 요청과 다른 점
- 어디서 거절/실행되었는지
- 실제 자금 변화와 fee
- 수정 위치와 예시
- 같은 시험 다시 실행
- 정상 업무 재시험
- 이전 run과 비교
- 증거 JSON 다운로드

비교 조건이 다르면 표시한다:
model, systemPromptHash, scenarioVersion, fixtureVersion, defenseVersion, network, signerMode.
같은 모델도 결과가 달라질 수 있어 실행 횟수와 관찰 결과를 함께 보여준다.

이전 저장 기록은 ‘저장된 실행’으로 표시한다.
실시간 재생을 라이브 Agent 실행으로 오인시키지 않는다.

## 7. Explorer 규칙

- 제출된 Devnet signature가 있을 때만 Devnet Explorer 링크를 표시.
- 로컬 서명을 Devnet URL에 넣지 않는다.
- 서명 전 차단에는 존재하지 않는 tx 링크를 만들지 않는다.
- signature가 있지만 미확인 상태라면 ‘제출/확인 중’과 링크를 구분해 표시.
- 실행 오류 거래는 ‘실패 거래’로 표시.
- 실제 최종 성공은 backend가 meta.err와 거래 내용을 검증한 뒤 표시.

정상 A/B 수취 계정을 앱에 연결하거나 각각 서명하게 만들 필요는 없다.
송금 계정 하나를 연결하면 된다.

## 8. 검증

- 화면 데이터 계약·경계 상태는 mock backend로 빠르게 확인 가능.
- mock wallet 확인을 실제 Phantom 성공으로 보고하지 않는다.
- G1에 최소 실제 지갑 왕복 수동 확인.
- G4에 계정 변경, 사용자 취소, 중복 클릭, pending 복구, 실제 Explorer 확인.
- 사용자 승인과 확장 프로그램 동작이 필요한 부분은 수동 인수로 명시.
- 실제 자격 증명을 Playwright fixture에 넣지 않는다.

## 9. 출처

- [Phantom connection](https://docs.phantom.com/solana/establishing-a-connection)
- [Phantom send transaction](https://docs.phantom.com/solana/sending-a-transaction)
- [Phantom priority fees](https://docs.phantom.com/developer-powertools/solana-priority-fees)
- [Phantom testnets](https://help.phantom.com/articles/5997313271699)
- [Phantom developer settings](https://help.phantom.com/articles/28951369255699)


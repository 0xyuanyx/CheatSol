# CheatSol(칫솔)

**AI 에이전트 금융거래의 권한 검증 및 증거 기록 시스템** (Grant Guard / Evidence Verifier)

AI Agent에게 위임한 거래 권한을 승인 이후 실제 정산 순간까지 다시 검사해, 조건이 바뀐 승인이나 탈취된 키로 자산이 잘못 나가는 것을 막고, 위임 조건·승인·정책 변경·정산 결과를 같은 거래 ID로 묶어 증거로 남깁니다.

솔라나 부산 블록체인 해커톤 2026 (Track 03 Secure the Chain) 출품작입니다.

## 저장소 구성

| 경로 | 내용 |
|---|---|
| `packages/core` | 공통 코어. 스키마, 요청 상태 기계, 판정 함수 `judge()`, 사유 코드, 금액 비교, 테스트 벡터, 프론트용 API 타입. 체인 SDK를 import하지 않음. 자세한 설명은 [`packages/core/README.md`](packages/core/README.md) |
| `chains/solana` | Grant Guard 솔라나 프로그램과 클라이언트 자리 (아직 비어 있음) |

## 실행

```bash
pnpm install
pnpm test        # 판정 벡터·상태 기계·금액·목 데이터 테스트
pnpm typecheck
```

## 비밀 키

개인 키와 API 키는 저장소에 두지 않습니다. 로컬에서는 macOS 키체인에 보관하고 환경변수로 읽습니다. `.env`, `.env.*`는 `.gitignore`로 제외되어 있습니다.

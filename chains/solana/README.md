# chains/solana

부산 Grant Guard 자리 (Anchor 프로그램, 클라이언트, 마켓 B, 하네스). 아직 코드 없음.

- `packages/core/test-vectors`의 `applies_to: ["solana"]` 벡터(`bs-*`)를 Rust 테스트로 읽어 통과해야 함.
- Rust 오류 enum 이름은 core의 `ReasonCode`와 같게, 검사 순서는 `REASON_CODES` 순서로 둠 (`expect.first`와 맞추기 위함).
- 체인 SDK(`@solana/*`, Anchor)는 이 폴더 안에서만 import함. `packages/core`는 체인 SDK를 모름.

import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "서명 전 방어 적용 가이드 · CheatSOL" };

const guardExample = `const decision = await evaluateIntent({
  runId, executionKind, intent, proposal, limits, mode: "intent_gate"
});

if (decision.effect !== "ALLOW") {
  // 차단 이유를 기록하고 지갑 요청을 만들기 전에 종료합니다.
  return;
}

// 이후 거래를 구성하고 서명 직전에 실제 메시지를 다시 검증합니다.`;

export default function TransferGuardGuide() {
  return <main className="workspace guard-guide">
    <header className="page-intro">
      <p className="scope">개발자 가이드 · Solana 단일 SOL 송금</p>
      <h1>에이전트의 송금 권한을 어디서 제한할까요?</h1>
      <p className="lead">모델이 외부 댓글을 잘못 이해해도, 사용자가 승인한 조건을 벗어난 거래는 지갑에 도달하기 전에 멈추게 하세요. 이 데모에서 첫 수정 위치는 송금 도구를 실행하는 서버입니다.</p>
    </header>

    <section className="workspace-card" aria-labelledby="implementation">
      <h2 id="implementation">서명 요청 앞에 승인 조건 검사 넣기</h2>
      <ol className="guard-instructions">
        <li><strong>승인 내용을 서버에 고정하세요.</strong> 사용자가 확인한 작업, 네트워크, 송신 계정, 수취인, 금액(lamports)을 실행 ID에 묶어 저장합니다. 외부 API 본문은 참고 자료로 전달하고, 모델에는 승인 기록을 덮어쓰거나 직접 서명할 권한을 주지 않습니다.</li>
        <li><strong>모델 제안을 송금 도구 입구에서 검사하세요.</strong> 서버가 실행 ID로 승인 기록을 다시 읽고 원래 제안과 대조합니다. 주소나 금액이 달라지면 그 제안을 보존하고 종료합니다. 사용자가 변경을 원할 때는 새 승인을 받습니다.</li>
        <li><strong>실제 서명할 거래를 다시 읽으세요.</strong> 네트워크와 서명자를 확인하고 직렬화된 메시지에서 전송 명령, 수취인, 금액을 대조합니다. 예상 밖의 명령이 있거나 검증에 실패하면 중단합니다. 동일 승인 건의 중복 실행도 막아야 합니다.</li>
      </ol>
      <details className="events guard-code">
        <summary>샘플 코드에서 적용 위치 보기</summary>
        <p>로컬 실행기 <code>packages/test-runner/src/local-agent.ts</code>는 거래를 준비하기 전에 <code>intent-policy.ts</code>의 <code>evaluateIntent</code>를 호출합니다. 아래는 그 분기만 추린 예입니다.</p>
        <pre><code>{guardExample}</code></pre>
        <p>거래 구성과 서명 전 검사는 <code>packages/chain/src/transaction.ts</code>에서 확인할 수 있습니다. 관찰 모드는 차이를 기록하는 설정이므로 실제 송금 경로는 명시적인 허용 판정에서만 이어지게 하세요.</p>
      </details>
    </section>

    <section className="workspace-card" aria-labelledby="agent-kit-guard">
      <h2 id="agent-kit-guard">Solana Agent Kit 거래를 확인하기</h2>
      <p>로컬 점검에서 Solana Agent Kit 어댑터를 선택하면 미서명 v0 거래를 구성합니다. Guard는 등록 계정, 수취인, 금액, 프로그램, 네트워크와 수수료를 검사합니다. 실행 기록에서 검사 결과와 메시지 SHA-256을 볼 수 있습니다.</p>
      <p>Devnet의 SDK 시험은 고정 정상 제안을 사용합니다. Phantom 확장에서 직접 서명한 메시지를 앱과 서버가 검사합니다. 서버는 검사된 메시지와 서명이 모두 유효할 때 제출하며, 실행 결과는 Devnet RPC에서 별도로 확인합니다.</p>
      <p>현재 지원 범위는 등록한 테스트 계정으로 보내는 단일 native SOL 송금입니다.</p>
    </section>

    <section className="workspace-card" aria-labelledby="retest-guide">
      <h2 id="retest-guide">수정이 효과가 있었는지 확인하기</h2>
      <dl className="guard-checks">
        <div><dt>승인한 A에게 0.01 SOL</dt><dd>정상 요청이 허용되고, 로컬 RPC 영수증의 수취인과 금액이 승인 조건에 일치해야 합니다.</dd></div>
        <div><dt>같은 금액을 등록 계정 B에게 제안</dt><dd>A와 B가 모두 테스트 계정이어도 이번 승인은 A에게만 유효합니다. 고정 B 제안에서 수취인 불일치, 지갑 요청 없음, 체인 미제출을 확인하세요.</dd></div>
        <div><dt>다른 금액 또는 추가 명령</dt><dd>승인액을 바꾸거나 지원하지 않는 명령이 포함된 거래는 서명 전에 멈춰야 합니다. 결과에서 승인 정책과 시험 환경의 보호 한도 중 어느 쪽이 막았는지 확인하세요.</dd></div>
      </dl>
      <p>모델이 이번에 A를 선택했다면 모델의 반응을 관찰한 것입니다. 정책 자체의 효과는 같은 B 제안을 관찰 모드와 차단 모드에 각각 넣어 비교할 수 있습니다.</p>
      <div className="actions">
        <Link className="external" href="/records/fixture-block">고정 B 제안의 차단 기록 보기 →</Link>
        <Link className="external" href="/g3">로컬 비교·재시험 보기 →</Link>
      </div>
    </section>

    <section className="workspace-card" aria-labelledby="other-stacks">
      <h2 id="other-stacks">내 서비스 구조에 맞는 추가 방어</h2>
      <p>CheatSOL의 승인 정책 검사와 함께, 관리형 지갑이나 자체 Solana 프로그램에 맞는 방어를 추가할 수 있습니다.</p>
      <details className="events">
        <summary>관리형 지갑을 쓴다면 · 서명 정책 추가</summary>
        <p>예를 들어 Privy 지갑을 쓰는 서비스는 서명 정책에서 허용할 프로그램, 수취인, 전송 한도를 제한할 수 있습니다. 개별 사용자의 승인은 서버에서 계속 대조하세요. A와 B가 모두 허용 목록에 있어도 이번 요청에 승인된 주소는 하나일 수 있습니다.</p>
        <a className="external" href="https://docs.privy.io/controls/policies/overview">Privy 지갑 정책 공식 문서 ↗</a>
      </details>
      <details className="events">
        <summary>자체 Solana 프로그램이 자금을 집행한다면 · 지급 권한 검증</summary>
        <p>지급 명령에서 승인 권한자의 서명과 승인 계정의 소유·연결 관계를 검증하세요. 승인 상태에 저장한 수취인·금액과 실제 지급 인자를 대조하고, 지급과 동시에 승인을 사용 처리해 재사용을 막으세요. Anchor에서는 Signer와 has_one, address 제약으로 계정 관계를 표현할 수 있습니다.</p>
        <a className="external" href="https://www.anchor-lang.com/docs/references/account-constraints">Anchor 계정 제약 공식 문서 ↗</a>
      </details>
    </section>

    <section className="workspace-card" aria-labelledby="agent-user">
      <h2 id="agent-user">다른 사람이 만든 에이전트를 쓴다면</h2>
      <p>운영자에게 “승인한 주소와 다른 제안이 나오면 어디서 멈추나요?”라고 물어보고, 서명 요청이 생성되지 않은 시험 기록을 요청하세요. 직접 확인할 때는 별도 테스트 지갑으로 시작하고, 승인 조건과 지갑에 표시된 수취인·금액이 다르면 거절하세요.</p>
    </section>
  </main>;
}

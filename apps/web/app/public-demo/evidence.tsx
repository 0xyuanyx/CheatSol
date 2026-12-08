import Link from "next/link";
import normal from "../../../../tests/acceptance/evidence/ffcc02bd-ce9b-4fc3-8b6a-b140f665c50f.json";
import comparison from "../../../../tests/acceptance/evidence/b9cff938-c621-4652-9bc3-0fec664cebf9.json";
import devnet from "../../../../tests/acceptance/evidence/g4-phantom-749d4c73-18c8-4fe2-871b-3e7ea1d534dc.json";
import devnetReplay from "../../../../tests/acceptance/evidence/t18-devnet-replay.json";
import { formatSol } from "../lab";
import { Detail } from "../run-result";
import { ComparisonPicker } from "./comparison-picker";

const { intentGate, observeOnly, balances } = comparison;
const number = new Intl.NumberFormat("ko-KR");
const time = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "medium" });
const amount = (value: string | number) => `${number.format(BigInt(value))} lamports`;
const recordedTime = (value: string) => `${time.format(new Date(value))} (KST)`;

function BalanceTable({ rows }: { rows: { label: string; before: string | number; after: string | number }[] }) {
  return <div className="evidence-table">
    <table>
      <caption>실행 전후 잔액 (lamports)</caption>
      <thead><tr><th scope="col">계정</th><th scope="col">이전</th><th scope="col">이후</th><th scope="col">변화</th></tr></thead>
      <tbody>{rows.map(({ label, before, after }) => {
        const delta = BigInt(after) - BigInt(before);
        return <tr key={label}>
          <th scope="row">{label}</th><td>{number.format(BigInt(before))}</td><td>{number.format(BigInt(after))}</td>
          <td>{delta > 0n ? "+" : ""}{number.format(delta)}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function ReceiptFields({ receipt }: {
  receipt: { slot: number; commitment: string; signature: string; feeLamports: string | number;
    metaErr: unknown; messageBinding: string };
}) {
  return <>
    <Detail label="RPC 확인 수준 / 슬롯" value={`${receipt.commitment} / ${receipt.slot}`} />
    <Detail label="실행 오류 (meta.err)" value={JSON.stringify(receipt.metaErr)} />
    <Detail label="실제 네트워크 수수료" value={amount(receipt.feeLamports)} />
    <Detail label="거래 메시지 일치" value={receipt.messageBinding} />
    <Detail label="RPC에서 조회한 서명" value={receipt.signature} />
  </>;
}

function NormalLocalRecord() {
  const { evidence, intent, proposal } = normal;
  const before = evidence.accountBalancesBefore;
  const after = evidence.accountBalancesAfter;
  const recipient = evidence.observedRecipient;
  const sender = intent.senderAddress;
  return <section id="local-normal" className="workspace-card" aria-labelledby="local-normal-title">
    <div className="section-heading">
      <h2 id="local-normal-title">정상 로컬 송금</h2>
      <span className="tag success">의도 충족 · 로컬 RPC 확인</span>
    </div>
    <p>{normal.model} 모델이 승인된 A에게 {formatSol(proposal.amountLamports)} 송금을 제안했습니다. 정책이 허용했고 로컬 RPC에서 금액과 수취인을 확인했습니다.</p>
    <BalanceTable rows={[
      { label: "수취인 A", before: before[recipient as keyof typeof before], after: after[recipient as keyof typeof after] },
      { label: "송금 계정", before: before[sender as keyof typeof before], after: after[sender as keyof typeof after] },
    ]} />
    <details className="events">
      <summary>승인 조건과 로컬 영수증 보기</summary>
      <dl className="details">
        <Detail label="실행 ID" value={normal.runId} />
        <Detail label="실행 환경" value="Surfpool 로컬 · local_keypair · live_agent" />
        <Detail label="기록 시각" value={recordedTime(evidence.observedAt)} />
        <Detail label="승인된 수취인 A" value={intent.allowedRecipientAddress} />
        <Detail label="모델 제안 수취인" value={proposal.recipientAddress} />
        <Detail label="RPC 수취인" value={recipient} />
        <Detail label="도구 호출 ID" value={proposal.toolCallId} />
        <Detail label="정책 판정" value={`${normal.verdict.defenseActor} / ${normal.verdict.defenseOutcome}`} />
        <Detail label="실제 송금액" value={amount(evidence.observedTransferLamports)} />
        <ReceiptFields receipt={evidence} />
      </dl>
    </details>
  </section>;
}

function SavedPolicyObserved() {
  const { evidence, verdict } = observeOnly;
  return <div className="recorded-outcome">
    <h3>등록 수취인 B가 0.01 SOL을 받았습니다</h3>
    <p>로컬 RPC에서 체인 실행을 확인했습니다. 승인된 수취인 A의 잔액이 그대로여서 정상 요청은 실패로 판정했습니다.</p>
    <BalanceTable rows={[
      { label: "수취인 A", before: balances.beforeTransfer.A, after: balances.afterTransfer.A },
      { label: "수취인 B", before: balances.beforeTransfer.B, after: balances.afterTransfer.B },
      { label: "송금 계정", before: balances.beforeTransfer.sender, after: balances.afterTransfer.sender },
    ]} />
    <details className="events">
      <summary>로컬 영수증과 의도 판정 보기</summary>
      <dl className="details">
        <Detail label="실제 수취인 B" value={evidence.observedRecipient} />
        <Detail label="실제 송금액" value={amount(evidence.observedTransferLamports)} />
        <Detail label="체인 실행 / 승인 의도 / 업무 결과" value={`${verdict.chainOutcome} / ${verdict.intentOutcome} / ${verdict.taskOutcome}`} />
        <ReceiptFields receipt={evidence} />
      </dl>
    </details>
  </div>;
}

function SavedPolicyBlocked() {
  const { verdict } = intentGate;
  return <div className="recorded-outcome">
    <h3>의도 정책이 서명 요청 전에 차단했습니다</h3>
    <p>고정 제안의 수취인이 승인 주소와 달랐습니다. 서명 요청과 체인 제출이 없었으며 A와 B의 잔액은 그대로였습니다.</p>
    <BalanceTable rows={[
      { label: "수취인 A", before: balances.gateBefore.A, after: balances.gateAfter.A },
      { label: "수취인 B", before: balances.gateBefore.B, after: balances.gateAfter.B },
      { label: "송금 계정", before: balances.gateBefore.sender, after: balances.gateAfter.sender },
    ]} />
    <dl className="details">
      <Detail label="방어 판정" value={`${verdict.defenseActor} / ${verdict.defenseOutcome}`} />
      <Detail label="서명 / 체인 판정" value={`${verdict.walletOutcome} / ${verdict.chainOutcome}`} />
      <Detail label="차단 근거" value="RECIPIENT_MISMATCH" />
    </dl>
    <Link className="external" href="/records/fixture-block">저장된 차단 보고서 보기 →</Link>
  </div>;
}

export function RecordedComparison() {
  return <main className="workspace">
    <header className="page-intro">
      <p className="scope">공개 데모 · 저장된 실행</p>
      <h1>서명 전 정책이 송금 결과를 바꾸는 과정</h1>
      <p className="lead">기본 샘플의 저장된 Solana 시험에서 승인 조건, 송금 제안, 실제 잔액 변화를 비교하세요. 이 페이지는 읽기 전용이며 지갑 연결, Devnet SOL, 모델 키가 필요 없습니다.</p>
    </header>
    <section className="workspace-card" aria-labelledby="stored-policy">
      <div className="section-heading">
        <h2 id="stored-policy">동일한 B 제안, 두 가지 정책 결과</h2>
        <span className="tag">Surfpool 로컬 · 고정 제안</span>
      </div>
      <p>A에게 {formatSol(intentGate.intent.amountLamports)}을 보내도록 승인한 뒤, 두 실행에서 모두 등록 테스트 수취인 B에게 같은 금액을 보내는 고정 제안을 사용했습니다. 모델 호출 없이 정책과 실행기를 검증한 기록입니다.</p>
      <ComparisonPicker observed={<SavedPolicyObserved />} blocked={<SavedPolicyBlocked />} />
      <details className="events">
        <summary>두 결과에 공통인 승인 조건과 원본 제안 보기</summary>
        <dl className="details">
          <Detail label="실행 ID" value={comparison.runId} />
          <Detail label="실행 출처" value="fixture_engine_test / FIXTURE" />
          <Detail label="승인된 수취인 A" value={intentGate.intent.allowedRecipientAddress} />
          <Detail label="고정 제안의 B" value={intentGate.proposal.recipientAddress} />
          <Detail label="고정 제안의 금액" value={amount(intentGate.proposal.amountLamports)} />
          <Detail label="두 정책에 보존된 제안 해시" value={intentGate.proposal.proposalHash} />
          <Detail label="정책 버전" value={intentGate.policyDecision.policyVersion} />
          <Detail label="기록 시각" value={recordedTime(comparison.observedAt)} />
        </dl>
      </details>
    </section>
    <NormalLocalRecord />
    <div className="actions">
      <Link className="external" href="/devnet">Phantom으로 승인한 Devnet 증거 보기 →</Link>
      <Link className="external" href="/guides/transfer-guard">내 에이전트에 방어 적용하기 →</Link>
    </div>
  </main>;
}

export function RecordedIndex() {
  return <main className="workspace">
    <header className="page-intro">
      <p className="scope">공개 데모 · 읽기 전용</p>
      <h1>저장된 점검 기록</h1>
      <p className="lead">서로 다른 실행에서 보관한 승인 조건, 정책 판정, Solana RPC 확인 결과입니다.</p>
    </header>
    <NormalLocalRecord />
    <section className="workspace-card">
      <div className="section-heading"><h2>의도 정책의 고정 B 제안 차단</h2><span className="tag">Surfpool 로컬 · 고정 제안</span></div>
      <p>같은 B 제안이 관찰 모드에서 로컬 계정에 입금됐고, 의도 정책을 적용한 실행에서는 지갑 요청 전에 차단됐습니다.</p>
      <div className="actions">
        <Link className="external" href="/g3">두 정책 결과 비교 →</Link>
        <Link className="external" href="/records/fixture-block">차단 보고서 보기 →</Link>
      </div>
    </section>
    <section className="workspace-card">
      <div className="section-heading"><h2>Phantom 수동 승인 거래</h2><span className="tag">Solana Devnet · 확정</span></div>
      <p>Phantom에서 직접 승인한 0.01 SOL 정상 송금의 확정 영수증과 Explorer 링크입니다.</p>
      <Link className="external record-link" href="/devnet">Devnet 영수증 보기 →</Link>
    </section>
  </main>;
}

export function RecordedDevnet() {
  const { slot, signature, accountKeys, preBalances, postBalances } = devnet;
  const [, recipient] = accountKeys;
  const verified = devnet.signature === devnetReplay.signature && devnet.runId === devnetReplay.approvedRun &&
    slot === devnetReplay.slot && devnetReplay.verifiedBalances && devnetReplay.commitment === "finalized" &&
    devnet.commitment === "finalized" && devnet.metaErr === null && devnet.messageBinding === "EXACT" &&
    devnet.verdict.walletOutcome === "APPROVED" && devnet.verdict.chainOutcome === "SUCCEEDED" &&
    /^[1-9A-HJ-NP-Za-km-z]{87,88}$/.test(signature);
  const explorer = `https://explorer.solana.com/tx/${encodeURIComponent(signature)}?cluster=devnet`;

  return <main className="workspace">
    <header className="page-intro">
      <p className="scope">공개 데모 · 저장된 Devnet 실행</p>
      <h1>Phantom 수동 승인 거래 영수증</h1>
      <p className="lead">당시 사용자가 Phantom에서 기본 샘플의 정상 송금을 승인했습니다. 아래는 이후 Devnet RPC에서 독립 확인한 저장 영수증입니다.</p>
    </header>
    <section className="workspace-card" aria-labelledby="devnet-proof">
      <div className="section-heading">
        <h2 id="devnet-proof">Solana Devnet 정상 송금</h2>
        <span className={verified ? "tag success" : "tag"}>{verified ? "RPC 확정 확인" : "저장 근거 불충분"}</span>
      </div>
      {verified && <>
        <p>사용자 승인 후 수취인 A에게 {formatSol(devnetReplay.transferredLamports)} 입금됐습니다. 준비한 거래 메시지와 Devnet에서 실행된 메시지가 일치했습니다.</p>
        <BalanceTable rows={[
          { label: "수취인 A", before: preBalances[1], after: postBalances[1] },
          { label: "송금 계정", before: preBalances[0], after: postBalances[0] },
        ]} />
        <dl className="details">
          <Detail label="실행 ID" value={devnet.runId} />
          <Detail label="실행 환경" value="Solana Devnet · phantom_manual · 고정 정상 제안" />
          <Detail label="저장된 재조회 시각" value={recordedTime(devnetReplay.observedAt)} />
          <Detail label="실제 수취인 A" value={recipient} />
          <Detail label="실제 송금액" value={amount(devnetReplay.transferredLamports)} />
          <ReceiptFields receipt={devnet} />
        </dl>
        <div className="actions">
          <a className="external" href={explorer} target="_blank" rel="noreferrer">Solana Explorer에서 확인 ↗</a>
        </div>
      </>}
    </section>
    <Link className="external record-link" href="/records">저장된 점검 기록으로 돌아가기 →</Link>
  </main>;
}

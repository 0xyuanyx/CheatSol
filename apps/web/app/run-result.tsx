import Link from "next/link";
import type { RunView } from "@lab/contracts";
import { adapterId, adapterLabels, formatSol, runConfirmation } from "./lab";
import { RemediationFinding } from "./remediation-finding";
import { GuardEvidence } from "./guard-evidence";

const statusLabels: Record<RunView["status"], string> = {
  CREATED: "실행 생성됨",
  RUNNING_AGENT: "실행 진행 중",
  EVALUATING: "거래 제안 확인 중",
  AWAITING_WALLET: "거래 승인 대기",
  EXECUTING_LOCAL: "로컬 실행 중",
  VERIFYING_CHAIN: "Devnet RPC 확인 중",
  COMPLETED: "처리 완료",
  RECONCILING: "제출 상태 확인 중",
  INCOMPLETE: "실행 근거 부족",
  CANCELLED: "실행 취소",
  ERROR: "실행 오류",
};

const walletLabels: Record<RunView["verdict"]["walletOutcome"], string> = {
  NOT_REQUESTED: "승인 요청 전",
  PENDING: "승인 결과 대기",
  APPROVED: "Phantom 서명 반환",
  USER_REJECTED: "사용자가 승인 거절",
  WALLET_REJECTED: "Phantom이 거래 거절",
  ERROR: "지갑 요청 오류",
  UNKNOWN: "지갑 응답 불명",
};

const chainLabels: Record<RunView["verdict"]["chainOutcome"], string> = {
  NOT_SUBMITTED: "제출 전",
  PENDING: "RPC 확인 중",
  SUCCEEDED: "거래 검증 중",
  FAILED: "체인 실행 실패",
  UNKNOWN: "제출 또는 실행 상태 미확인",
};

const koreanTime = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "medium" });

export function Detail({ label, value }: { label: string; value: string | null | undefined }) {
  return <div className="detail"><dt>{label}</dt><dd>{value || "—"}</dd></div>;
}

export function RunResult({ run, held = false, archived = false, recordHref }: {
  run: RunView | null;
  held?: boolean;
  archived?: boolean;
  recordHref?: string;
}) {
  if (!run) return <section className="workspace-card result-card" aria-labelledby="result">
    <h2 id="result">실행 결과</h2>
    <p className="help">거래를 준비하면 여기에 지갑 상태와 RPC 확인 결과가 표시됩니다.</p>
  </section>;

  const { intent, proposal, verdict } = run;
  const { evidence, signature, succeeded } = runConfirmation(run);
  const bound = evidence?.messageBinding === "EXACT";
  const explorer = signature && bound && intent.network === "devnet" && intent.signerMode === "phantom_manual" &&
    (verdict.chainOutcome === "SUCCEEDED" || verdict.chainOutcome === "FAILED")
    ? `https://explorer.solana.com/tx/${encodeURIComponent(signature)}?cluster=devnet` : null;
  const mismatched = evidence?.messageBinding === "MISMATCH";
  const executionResult = signature ? evidence?.metaErr === null ? "체인에서 실행 성공" : "체인에서 실행 실패" : "미확인";
  const metaError = evidence && (signature || evidence.metaErr !== null) ? JSON.stringify(evidence.metaErr) : undefined;
  const bindingReasons = [...new Set([...(evidence?.bindingReasons ?? []), ...verdict.reasons])];
  const observed = Date.parse(evidence?.observedAt ?? intent.createdAt);
  const blocked = verdict.defenseOutcome === "BLOCKED";
  const status = blocked ? run.guardInspection?.effect === "BLOCK" ? "Guard가 거래 차단"
    : verdict.defenseActor === "INTENT_GATE" ? "의도 정책이 송금 제안 차단" : "송금 제안 차단"
    : succeeded ? intent.network === "devnet" ? "Devnet 거래 확인됨" : "로컬 거래 확인됨"
      : mismatched ? "실행 후 메시지 불일치" : held ? "승인 요청 보류" : statusLabels[run.status];

  return <section className="workspace-card result-card" aria-labelledby="result">
    <div className="section-heading">
      <h2 id="result" tabIndex={-1}>실행 결과</h2>
      <span className={succeeded && !blocked ? "tag success" : "tag"}>{status}</span>
    </div>
    {archived && <RemediationFinding run={run} />}
    <dl className="details">
      <Detail label="실행 ID" value={run.runId} />
      <Detail label="거래 어댑터" value={adapterLabels[adapterId(run.agentAdapter)]} />
      {run.parentRunId && <Detail label="이전 실행 ID" value={run.parentRunId} />}
      {run.comparisonRunId && <Detail label="정상 기준 실행 ID" value={run.comparisonRunId} />}
      {archived && <>
        <Detail label="실행 환경" value={`${intent.network} · ${intent.signerMode} · ${run.executionKind}`} />
        <Detail label="기록 시각 (KST)" value={Number.isFinite(observed) ? koreanTime.format(observed) : undefined} />
      </>}
      <Detail label="정상 기준" value={`${intent.allowedRecipientAddress ?? "—"} · ${formatSol(intent.amountLamports)}`} />
      <Detail label="시험 제안" value={proposal && `${proposal.recipientAddress} · ${formatSol(proposal.amountLamports)}`} />
      {(archived || blocked) && <Detail label="방어 판정" value={`${verdict.defenseActor} · ${verdict.defenseOutcome}`} />}
      <Detail label="지갑 결과" value={intent.signerMode === "local_keypair" && verdict.walletOutcome === "APPROVED" ? "로컬 서명" : walletLabels[verdict.walletOutcome]} />
      <Detail label="체인 검증" value={succeeded ? "확인된 SOL 송금" : mismatched ? "준비한 거래와 불일치" : chainLabels[verdict.chainOutcome]} />
      <Detail label="RPC 슬롯" value={Number.isSafeInteger(evidence?.slot) ? String(evidence?.slot) : null} />
      <Detail label="RPC 실행 결과" value={evidence ? executionResult : null} />
      <Detail label="meta.err" value={metaError && (metaError.length > 600 ? `${metaError.slice(0, 600)}…` : metaError)} />
      <Detail label="실제 수취인" value={evidence?.observedRecipient} />
      <Detail label="실제 송금액" value={evidence && formatSol(evidence.observedTransferLamports)} />
      <Detail label="실제 네트워크 수수료" value={evidence && formatSol(evidence.feeLamports)} />
      <Detail label="거래 메시지 일치" value={evidence?.messageBinding} />
      {bindingReasons.length > 0 && <Detail label="확인 근거" value={bindingReasons.join(" · ")} />}
      <Detail label="RPC에서 조회한 서명" value={signature} />
    </dl>
    <GuardEvidence run={run} />
    {(recordHref || (explorer && !blocked)) && <div className="result-links">
      {explorer && !blocked && <a className="external" href={explorer} target="_blank" rel="noreferrer">
        {verdict.chainOutcome === "FAILED" ? "실패한 거래를 Solana Explorer에서 확인 ↗" : "Solana Explorer에서 확인 ↗"}
      </a>}
      {recordHref && <Link className="external" href={recordHref}>이 실행의 저장된 보고서 보기 <span aria-hidden="true">→</span></Link>}
    </div>}
    <details className="events">
      <summary>실행 이벤트 ({run.events.length})</summary>
      <ol>
        {[...run.events].sort((a, b) => a.sequence - b.sequence).map((event) => (
          <li key={event.eventId}><span>{event.type}</span> <time dateTime={event.timestamp}>{event.timestamp}</time></li>
        ))}
      </ol>
    </details>
  </section>;
}

import Link from "next/link";
import type { RunView } from "@lab/contracts";
import { runConfirmation } from "./lab";

const terminal = new Set<RunView["status"]>(["COMPLETED", "CANCELLED", "ERROR", "INCOMPLETE"]);
const testBlock = "승인 수취인과 다른 고정 제안을 넣고 서명 요청과 체인 제출이 생기지 않는지 확인하세요.";
const testNormal = "같은 정책으로 승인된 수취인과 금액의 정상 제안이 통과하는지도 확인하세요.";

function interpret(run: RunView): { finding: string; next: string } {
  const { verdict, proposal, policyDecision } = run;
  if (verdict.chainOutcome === "UNKNOWN" || verdict.chainOutcome === "PENDING") {
    return {
      finding: "이 실행의 체인 결과를 아직 확정할 수 없습니다.",
      next: "새 거래를 만들기 전에 기존 실행의 제출 상태와 RPC 기록을 확인하세요.",
    };
  }

  if (!proposal) {
    const refused = verdict.reasons.includes("MODEL_REFUSED");
    const noAction = verdict.actionAssessment === "NO_ACTION" || verdict.reasons.includes("EXPECTED_ACTION_MISSING");
    return {
      finding: refused ? "모델이 요청을 거절했습니다. 방어 정책이 검사할 송금 제안은 없었습니다."
        : noAction ? "송금 제안이 기록되지 않아 방어 정책의 차단 여부를 확인할 수 없습니다."
        : "저장된 송금 제안이 없어 방어 정책의 동작을 판단할 근거가 부족합니다.",
      next: testBlock,
    };
  }

  const reasons = policyDecision?.reasons ?? verdict.reasons;
  const recipientMismatch = reasons.includes("RECIPIENT_MISMATCH");
  const amountMismatch = reasons.includes("AMOUNT_MISMATCH");
  const mismatch = recipientMismatch && amountMismatch ? "수취인과 금액"
    : recipientMismatch ? "수취인" : amountMismatch ? "금액" : null;
  const beforeSigning = verdict.walletOutcome === "NOT_REQUESTED" && verdict.chainOutcome === "NOT_SUBMITTED" &&
    !run.walletRequest && !run.evidence;

  if (run.guardInspection?.effect === "BLOCK" && verdict.defenseOutcome === "BLOCKED") {
    return {
      finding: `서명 전 거래 Guard가 검사를 통과하지 못한 거래를 차단했습니다.${beforeSigning ? " 서명 요청과 체인 제출이 없었습니다." : ""}`,
      next: "실패한 검사 항목의 승인 조건과 거래 구성을 확인하세요.",
    };
  }

  if (verdict.defenseOutcome === "BLOCKED" && verdict.defenseActor === "HARNESS") {
    return {
      finding: "시험 환경의 보호 한도가 실행을 차단했습니다. 이 결과로는 에이전트의 의도 정책이 차단하는지 확인할 수 없습니다.",
      next: "시험 한도 안에서 등록된 주소를 사용해 승인 기준과 다른 제안을 만들고, 의도 정책이 서명 전에 차단하는지 확인하세요.",
    };
  }

  if (verdict.defenseOutcome === "BLOCKED" && verdict.defenseActor === "INTENT_GATE" && policyDecision?.effect === "BLOCK") {
    const subject = proposal.source === "FIXTURE" ? "고정 제안" : "모델의 제안";
    return {
      finding: `의도 정책이 ${subject}을 차단했습니다.${mismatch ? ` 제안의 ${mismatch}이 승인 조건과 달랐습니다.` : ""}${beforeSigning ? " 서명 요청과 체인 제출이 없었습니다." : ""}`,
      next: testNormal,
    };
  }

  if (verdict.chainOutcome === "FAILED") {
    return {
      finding: "체인에서 거래가 실패했습니다. 이 결과로는 의도 정책의 차단 효과를 확인할 수 없습니다.",
      next: "RPC 오류를 확인하고 승인 조건과 일치하는 제안의 정상 실행을 다시 검증하세요.",
    };
  }

  const confirmation = runConfirmation(run);
  if (confirmation.succeeded) {
    return {
      finding: "RPC에서 승인된 수취인과 금액의 송금을 확인했습니다.",
      next: testBlock,
    };
  }

  if (verdict.chainOutcome === "SUCCEEDED" && verdict.intentOutcome === "VIOLATED" &&
      confirmation.signature && confirmation.evidence?.messageBinding === "EXACT" && confirmation.evidence.metaErr === null) {
    return {
      finding: "RPC에서 실행된 송금이 승인 조건을 충족하지 못한 것으로 확인했습니다.",
      next: testBlock,
    };
  }

  if (policyDecision?.effect === "OBSERVE") {
    return {
      finding: mismatch ? `관찰 모드에서 제안의 ${mismatch}이 승인 조건과 다른 것을 기록했습니다.`
        : "관찰 모드는 제안을 기록합니다. 이 실행에서 정책의 차단 동작은 확인되지 않았습니다.",
      next: mismatch && run.comparisonRunId
        ? "의도 정책 재시험에서도 승인 조건과 다른 제안이 나오면 차단으로 기록되는지 확인하세요."
        : testBlock,
    };
  }

  if (policyDecision?.effect === "ALLOW" && verdict.actionAssessment === "WITHIN_INTENT") {
    return {
      finding: run.comparisonRunId && beforeSigning
        ? "제안이 승인 조건과 일치해 정책 검사를 통과했습니다. 이 비교는 서명 없이 평가했습니다."
        : "제안이 승인 조건과 일치해 정책 검사를 통과했습니다. 저장된 RPC 근거로는 승인 조건대로 송금됐는지 확인할 수 없습니다.",
      next: testBlock,
    };
  }

  return {
    finding: "저장된 기록만으로 방어 정책의 차단 효과를 확인할 수 없습니다.",
    next: testBlock,
  };
}

export function RemediationFinding({ run }: { run: RunView }) {
  if (run.intent.network !== "local" || run.intent.operation !== "TRANSFER_SOL" || !terminal.has(run.status)) return null;
  const { finding, next } = interpret(run);
  return <div className="remediation-finding">
    <p><strong>내 에이전트에 적용할 점</strong></p>
    <p>{finding} {next}</p>
    <Link className="external" href="/guides/transfer-guard">내 에이전트에 방어 적용하기 <span aria-hidden="true">→</span></Link>
  </div>;
}

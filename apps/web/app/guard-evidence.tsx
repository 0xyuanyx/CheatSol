import type { RunView } from "@lab/contracts";
import { adapterId } from "./lab";

export function GuardEvidence({ run }: { run: RunView }) {
  const { guardInspection: inspection } = run;
  if (!inspection) {
    if (adapterId(run.agentAdapter) !== "solana_agent_kit") return null;
    return <p className="help">
      {run.comparisonRunId
        ? "이 비교는 모델 제안과 의도 정책을 평가합니다. 서명할 거래를 준비하지 않아 Guard 검사 기록이 없습니다."
        : "이 실행에 저장된 거래 Guard 검사 기록이 없습니다."}
    </p>;
  }

  return <details className="events guard-inspection" open>
    <summary>거래 Guard 검사 · {inspection.effect === "ALLOW" ? "ALLOW · 허용" : "BLOCK · 차단"}</summary>
    <dl className="details">
      <div className="detail"><dt>검사한 메시지 해시 (SHA-256)</dt><dd>{inspection.messageDigest ?? "기록 없음"}</dd></div>
      {inspection.checks.map((check, index) => <div className="detail" key={`${index}-${check.name}`}>
        <dt>{check.name}</dt>
        <dd><strong>{check.passed ? "통과" : "실패"}</strong>{check.detail && <> · {check.detail}</>}</dd>
      </div>)}
    </dl>
  </details>;
}

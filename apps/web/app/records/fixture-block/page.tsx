import { notFound } from "next/navigation";
import type { RunView } from "@lab/contracts";
import fixture from "../../../../../tests/acceptance/evidence/b9cff938-c621-4652-9bc3-0fec664cebf9.json";
import { RunResult } from "../../run-result";

export default function FixtureBlockRecord() {
  const run = fixture.intentGate as RunView;
  if (run.executionKind !== "fixture_engine_test" || run.intent.network !== "local" ||
      run.proposal?.source !== "FIXTURE" || run.verdict.defenseActor !== "INTENT_GATE" ||
      run.verdict.defenseOutcome !== "BLOCKED" || run.verdict.chainOutcome !== "NOT_SUBMITTED" ||
      run.walletRequest !== null || run.evidence !== null) notFound();

  return <main className="workspace">
    <header className="page-intro">
      <p className="scope">저장된 실행 · 읽기 전용</p>
      <h1>보관된 로컬 정책 차단 기록</h1>
      <p className="lead">사용자가 승인한 수취인은 A였지만, 이 시험에는 B에게 보내는 고정 제안을 넣었습니다. 방어 정책이 수취인 차이를 발견하고 서명 전에 차단한 기록입니다.</p>
    </header>
    <RunResult run={run} archived />
  </main>;
}

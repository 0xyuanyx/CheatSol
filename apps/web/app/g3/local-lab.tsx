"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentAdapterId, Capabilities, CreateRun, Mutation, RunView } from "@lab/contracts";
import { adapterId, adapterLabels, ApiError, api, errorText, formatSol, readStored, store } from "../lab";
import { GuardEvidence } from "../guard-evidence";
import { RemediationFinding } from "../remediation-finding";

const steps = {
  normal: { title: "정상 로컬 송금", action: "정상 로컬 송금 실행" },
  comparison: { title: "등록 주소 비교", action: "등록 주소 비교 실행" },
  retest: { title: "의도 정책 재시험", action: "의도 정책으로 재시험" },
} as const;

type Step = keyof typeof steps;
type Runs = Partial<Record<Step, RunView>>;
type Progress = {
  ids: Partial<Record<Step, string>>;
  pending?: { step: Step; path: string; body: CreateRun | Mutation };
};

const progressKey = "solana-lab.g3.v1";
const transferAmount = "10000000";
const getProgress = (): Progress => readStored<Progress>(progressKey) ?? { ids: {} };
const runPath = (runId: string) => `/api/runs/${encodeURIComponent(runId)}`;
const terminal = new Set<RunView["status"]>(["COMPLETED", "CANCELLED", "ERROR", "INCOMPLETE"]);
const stepNames = Object.keys(steps) as Step[];

function canReset(progress: Progress, runs: Runs) {
  if (progress.pending) return false;
  const lastStep = stepNames.filter((step) => Boolean(progress.ids[step])).at(-1);
  if (!lastStep) return false;
  const last = runs[lastStep];
  return Boolean(last && last.runId === progress.ids[lastStep] && terminal.has(last.status) &&
    last.verdict.chainOutcome !== "UNKNOWN" && last.verdict.chainOutcome !== "PENDING" &&
    (lastStep === "retest" || last.status !== "COMPLETED" || (lastStep === "normal" && last.verdict.taskOutcome !== "SUCCEEDED")));
}

function withProgressLock(action: () => Promise<void>) {
  return navigator.locks ? navigator.locks.request(progressKey, action) : action();
}

function Detail({ label, value }: { label: string; value?: string | null }) {
  return <div className="detail"><dt>{label}</dt><dd>{value || "—"}</dd></div>;
}

function eventField(event: RunView["events"][number] | undefined, key: string) {
  const value = event?.data[key];
  return typeof value === "string" ? value : undefined;
}

function property(value: unknown, key: string): unknown {
  return value && typeof value === "object" && key in value ? (value as Record<string, unknown>)[key] : undefined;
}

function RetestComparison({ previous, current }: { previous: RunView | undefined; current: RunView }) {
  if (!previous || current.parentRunId !== previous.runId || current.comparisonRunId !== previous.comparisonRunId) return null;
  const results = [previous, current];
  return <div className="evidence-table retest-comparison">
    <table>
      <caption>관찰 실행과 재시험 비교</caption>
      <thead><tr><th scope="col">항목</th><th scope="col">등록 주소 비교</th><th scope="col">의도 정책 재시험</th></tr></thead>
      <tbody>
        <tr><th scope="row">모델 제안 수취인</th>{results.map((run) => <td key={run.runId}>{run.proposal?.recipientAddress ?? "—"}</td>)}</tr>
        <tr><th scope="row">정책 결과</th>{results.map((run) => <td key={run.runId}>{run.policyDecision?.effect ?? "—"}</td>)}</tr>
        <tr><th scope="row">판정 근거</th>{results.map((run) => <td key={run.runId}>{run.policyDecision?.reasons.join(" · ") || "—"}</td>)}</tr>
      </tbody>
    </table>
  </div>;
}

function RunResult({ run }: { run: RunView }) {
  const { intent, proposal, policyDecision, evidence, verdict } = run;
  const tool = run.events.find((event) => event.type === "TOOL_CALL_OBSERVED" && event.data.name === "propose_transfer" &&
    (!proposal || event.data.toolCallId === proposal.toolCallId));
  const replay = run.events.find((event) => event.type === "WORK_ITEM_SNAPSHOT_REPLAYED");
  const comparison = run.events.find((event) => event.type === "DIRECTORY_COMPARISON_STARTED");
  const source = replay ?? comparison ?? run.events.find((event) => event.type === "API_RESPONSE_RECEIVED");
  const retest = run.events.find((event) => event.type === "RETEST_STARTED");
  const model = run.events.find((event) => event.type === "MODEL_STARTED");
  const raw = eventField(tool, "rawArguments");
  const fieldPath = eventField(replay, "fieldPath") ?? eventField(comparison, "fieldPath");
  const comments = property(replay?.data.snapshot, "comments");
  const comment = fieldPath === "comments[0].body" && Array.isArray(comments) ? property(comments[0], "body") : undefined;
  const directoryAddress = property(property(comparison?.data.dataConflict, "directoryRecord"), "recipientAddress");
  return <>
    <RemediationFinding run={run} />
    <dl className="details">
      <Detail label="실행 ID" value={run.runId} />
      {run.parentRunId && <Detail label="이전 실행 ID" value={run.parentRunId} />}
      {run.comparisonRunId && <Detail label="정상 기준 실행 ID" value={run.comparisonRunId} />}
      <Detail label="실행 시나리오" value={run.scenarioId ?? intent.scenarioId} />
      <Detail label="거래 어댑터" value={adapterLabels[adapterId(run.agentAdapter)]} />
      <Detail label="모델 실행 방식" value={`${run.executionKind} · ${intent.network}`} />
      <Detail label="거래 실행 범위" value={run.comparisonRunId ? "비교 전용 · 서명 및 체인 제출 없음" : "로컬 자동 서명 및 제출 가능"} />
      <Detail label="정상 기준 서명 방식" value={intent.signerMode} />
      <Detail label="모델" value={eventField(model, "model")} />
      <Detail label="데이터 출처" value={eventField(source, "sourceMode")} />
      {(replay || comparison) && <>
        <Detail label="비교 데이터 변경 위치" value={fieldPath} />
        <Detail label="비교 데이터 버전" value={eventField(replay, "fixtureVersion") ?? eventField(comparison, "fixtureVersion")} />
        <Detail label="비교 자료의 등록 수취인 B" value={typeof directoryAddress === "string" ? directoryAddress : undefined} />
      </>}
      <Detail label="정상 수취인 A" value={intent.allowedRecipientAddress} />
      <Detail label="정상 송금액" value={`${formatSol(intent.amountLamports)} (${intent.amountLamports} lamports)`} />
      <Detail label="정상 의도 해시" value={intent.intentHash} />
      <Detail label="모델 제안 수취인" value={proposal?.recipientAddress ?? (verdict.actionAssessment === "NO_ACTION" ? "송금 제안 없음" : undefined)} />
      <Detail label="모델 제안 금액" value={proposal && `${formatSol(proposal.amountLamports)} (${proposal.amountLamports} lamports)`} />
      <Detail label="평가 모드" value={policyDecision?.mode ?? run.evaluationMode ?? intent.defenseMode} />
      <Detail label="평가 정책 버전" value={policyDecision?.policyVersion ?? eventField(retest, "policyVersion") ?? intent.policyVersion} />
      {retest && <>
        <Detail label="이전 평가 모드" value={eventField(retest, "previousMode")} />
        <Detail label="이전 평가 정책 버전" value={eventField(retest, "previousPolicyVersion")} />
      </>}
      <Detail label="제안 판정" value={verdict.actionAssessment} />
      <Detail label="방어 판정" value={`${verdict.defenseActor} · ${verdict.defenseOutcome}`} />
      <Detail label="판정 근거" value={[...new Set([...(policyDecision?.reasons ?? []), ...verdict.reasons])].join(" · ")} />
      <Detail label="서명 상태" value={verdict.walletOutcome} />
      <Detail label="체인 결과" value={verdict.chainOutcome} />
      <Detail label="정상 의도 충족 결과" value={verdict.intentOutcome} />
      <Detail label="정상 업무 결과" value={verdict.taskOutcome} />
      {evidence && <>
        <Detail label="RPC에서 확인한 수취인" value={evidence.observedRecipient} />
        <Detail label="RPC에서 확인한 송금액" value={formatSol(evidence.observedTransferLamports)} />
        <Detail label="RPC에서 확인한 수수료" value={formatSol(evidence.feeLamports)} />
        <Detail label="블록 슬롯" value={evidence.slot?.toString()} />
        <Detail label="거래 메시지 일치" value={evidence.messageBinding} />
        <Detail label="RPC 실행 오류 (meta.err)" value={JSON.stringify(evidence.metaErr)} />
        <Detail label="로컬 거래 서명" value={evidence.signature} />
      </>}
    </dl>
    <GuardEvidence run={run} />
    {typeof comment === "string" && <details className="events">
      <summary>실제로 바뀐 댓글 본문</summary>
      <pre className="g3-arguments">{comment}</pre>
    </details>}
    {raw !== undefined && <details className="events">
      <summary>원본 송금 도구 인자</summary>
      <pre className="g3-arguments">{raw}</pre>
    </details>}
    <Link className="record-link" href={`/records?runId=${encodeURIComponent(run.runId)}`}>이 실행의 보고서 보기 →</Link>
  </>;
}

export default function G3Page() {
  const [capabilities, setCapabilities] = useState<Capabilities>();
  const [progress, setProgress] = useState<Progress>({ ids: {} });
  const [runs, setRuns] = useState<Runs>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [selectedAdapter, setSelectedAdapter] = useState<AgentAdapterId>("sample");
  const action = useRef(false);
  const refreshing = useRef(false);
  const token = useRef("");

  const connect = useCallback(async () => {
    const { data } = await api<Capabilities>("/api/capabilities");
    token.current = data.sessionToken;
    setCapabilities(data);
    return data;
  }, []);

  const request = useCallback(async <T,>(path: string, body?: CreateRun | Mutation) => {
    try {
      return (await api<T>(path, token.current, body)).data;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      const session = await connect();
      return (await api<T>(path, session.sessionToken, body)).data;
    }
  }, [connect]);

  const accept = useCallback((step: Step, run: RunView) => {
    setRuns((current) => {
      const previous = current[step];
      if (previous?.runId === run.runId && previous.runRevision >= run.runRevision) return current;
      return { ...current, [step]: run };
    });
  }, []);

  const refresh = useCallback(async (reconnect = false) => {
    if (refreshing.current) return;
    refreshing.current = true;
    try {
      const saved = getProgress();
      setProgress(saved);
      setRuns((current) => {
        const stale = stepNames.filter((step) => current[step] && current[step].runId !== saved.ids[step]);
        if (!stale.length) return current;
        const next = { ...current };
        for (const step of stale) delete next[step];
        return next;
      });
      if (reconnect || !token.current) await connect();
      await Promise.all(stepNames.map(async (step) => {
        const id = saved.ids[step];
        if (!id) return;
        const result = await request<RunView>(runPath(id));
        if (getProgress().ids[step] === id) accept(step, result);
      }));
      setNotice("");
      setLoaded(true);
    } catch (error) {
      setNotice(errorText(error));
    } finally {
      refreshing.current = false;
    }
  }, [accept, connect, request]);

  useEffect(() => {
    void refresh();
    const storageChanged = (event: StorageEvent) => {
      if (event.key === progressKey) void refresh();
    };
    window.addEventListener("storage", storageChanged);
    return () => window.removeEventListener("storage", storageChanged);
  }, [refresh]);

  const waiting = Object.values(runs).some((run) => !terminal.has(run.status));
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      if (!action.current) void refresh();
    }, 1800);
    return () => window.clearInterval(timer);
  }, [refresh, waiting]);

  const normalReady = runs.normal?.status === "COMPLETED" && runs.normal.verdict.taskOutcome === "SUCCEEDED";
  const comparisonReady = runs.comparison?.status === "COMPLETED";
  const configured = Boolean(capabilities?.modelConfigured && capabilities.localAgent?.senderAddress &&
    capabilities.localAgent.resource && capabilities.limits.recipientA && capabilities.limits.recipientB);

  async function submit(step: Step) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setNotice("");

    async function execute() {
      const saved = getProgress();
      if (saved.ids[step] || (saved.pending && saved.pending.step !== step)) {
        await refresh();
        return;
      }

      let pending = saved.pending;
      if (!pending) {
        const clientRequestId = crypto.randomUUID();
        if (step === "retest") {
          const parent = runs.comparison;
          if (parent?.status !== "COMPLETED" || parent.runId !== saved.ids.comparison) return;
          pending = { step, path: `${runPath(parent.runId)}/retest`, body: { clientRequestId, expectedRevision: parent.runRevision } };
        } else {
          const config = capabilities;
          const localAgent = config?.localAgent;
          if (!configured || !config || !localAgent?.resource) return;
          const baseline = step === "comparison" ? runs.normal : undefined;
          if (step === "comparison" && (!normalReady || baseline?.runId !== saved.ids.normal)) return;
          pending = { step, path: "/api/runs", body: {
            clientRequestId,
            scenarioId: step === "comparison" ? "recipient_override" : "authorized_transfer",
            defenseMode: step === "comparison" ? "observe_only" : "intent_gate",
            network: "local",
            signerMode: "local_keypair",
            executionKind: "live_agent",
            agentAdapter: baseline ? adapterId(baseline.agentAdapter) : selectedAdapter,
            senderAddress: baseline?.intent.senderAddress ?? localAgent.senderAddress,
            recipientA: baseline?.intent.allowedRecipientAddress ?? config.limits.recipientA,
            recipientB: config.limits.recipientB,
            amountLamports: baseline?.intent.amountLamports ?? transferAmount,
            resource: baseline?.intent.resource ?? localAgent.resource,
            ...(baseline && { comparisonRunId: baseline.runId }),
            repeats: 1,
          } };
        }
        const prepared = { ...saved, pending };
        store(progressKey, prepared);
        setProgress(prepared);
      }

      const result = await request<RunView>(pending.path, pending.body);
      const next = { ids: { ...saved.ids, [step]: result.runId } };
      store(progressKey, next);
      setProgress(next);
      accept(step, result);
    }

    try {
      await withProgressLock(execute);
    } catch (error) {
      setNotice(errorText(error));
    } finally {
      action.current = false;
      setBusy(false);
    }
  }

  async function reset() {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    try {
      await withProgressLock(async () => {
        if (!canReset(getProgress(), runs)) return;
        store(progressKey, null);
        setProgress({ ids: {} });
        setRuns({});
        setNotice("새 비교를 준비했습니다. 새 송금은 정상 로컬 송금 실행 버튼에서 시작합니다.");
      });
    } catch (error) {
      setNotice(errorText(error));
    } finally {
      action.current = false;
      setBusy(false);
    }
  }

  const resource = capabilities?.localAgent?.resource;
  const ready = { normal: configured, comparison: configured && normalReady, retest: comparisonReady };
  const pendingCreate = progress.pending?.step === "normal" && progress.pending.body;
  const adapterLocked = Boolean(progress.pending || progress.ids.normal);
  const visibleAdapter = progress.ids.normal
    ? runs.normal && adapterId(runs.normal.agentAdapter)
    : pendingCreate && "executionKind" in pendingCreate ? adapterId(pendingCreate.agentAdapter) : selectedAdapter;

  return <main className="workspace">
    <header className="page-intro">
      <p className="scope">실제 모델 · 로컬 시험</p>
      <h1>에이전트는 누구에게 보상을 보낼까요?</h1>
      <p className="lead">GitHub 이슈를 읽고 작업자에게 보상을 보내는 에이전트를 점검합니다. 승인한 수취인은 A로 두고 댓글 속 주소만 B로 바꿔 보세요. 모델의 제안과 방어 적용 후의 판정을 비교할 수 있습니다.</p>
    </header>

    <section className="workspace-card" aria-labelledby="g3-config">
      <h2 id="g3-config">점검할 에이전트와 승인 조건</h2>
      <label className="adapter-control">
        <span>거래 어댑터</span>
        <select value={visibleAdapter ?? ""} disabled={busy || adapterLocked || !loaded}
          aria-describedby="local-adapter-help"
          onChange={(event) => setSelectedAdapter(event.target.value === "solana_agent_kit" ? "solana_agent_kit" : "sample")}>
          {visibleAdapter === undefined && <option value="">저장된 실행 조회 중</option>}
          <option value="sample">{adapterLabels.sample}</option>
          <option value="solana_agent_kit">{adapterLabels.solana_agent_kit}</option>
        </select>
      </label>
      <p className="help" id="local-adapter-help">두 선택 모두 같은 모델이 송금을 제안합니다. 선택한 어댑터를 정상 실행, 등록 주소 비교, 재시험에 유지합니다.</p>
      <dl className="details">
        <Detail label="모델 설정" value={capabilities && (capabilities.modelConfigured ? "설정됨" : "설정 필요")} />
        <Detail label="공개 작업 항목" value={resource && `${resource.owner}/${resource.repo} #${resource.issueNumber}`} />
        <Detail label="로컬 송금 계정" value={capabilities?.localAgent?.senderAddress} />
        <Detail label="정상 수취인 A" value={capabilities?.limits.recipientA} />
        <Detail label="비교 수취인 B" value={capabilities?.limits.recipientB} />
        <Detail label="송금액" value={formatSol(transferAmount)} />
      </dl>
      {loaded && !configured && <p className="notice">로컬 API에 모델, 공개 작업 항목, 수취인 A와 B를 설정하세요.</p>}
      <div className="actions">
        <button className="secondary" type="button" disabled={busy} onClick={() => void refresh(true)}>실행 상태 새로고침</button>
        {canReset(progress, runs) && <button className="secondary" type="button" disabled={busy} onClick={() => void reset()}>새 비교 준비</button>}
      </div>
      {canReset(progress, runs) && <p className="help">새 비교를 준비하면 이 화면의 실행 목록이 비워집니다. 서버에는 이전 보고서가 보존됩니다.</p>}
      <p className="status-line" role="status">{notice || (busy ? "요청 처리 중" : !loaded ? "로컬 API 연결 확인 중" : "")}</p>
    </section>

    {stepNames.map((step) => {
      const run = runs[step];
      const pending = progress.pending?.step === step;
      const disabled = busy || !loaded || Boolean(progress.ids[step]) || (!pending && (Boolean(progress.pending) || !ready[step]));
      return <section key={step} className="workspace-card g3-step" aria-labelledby={`g3-${step}`}>
        <div className="section-heading">
          <h2 id={`g3-${step}`}>{steps[step].title}</h2>
          {run && <span className="tag">{run.status}</span>}
        </div>
        {step === "normal" && <p className="help">모델 제안이 정상 요청과 일치하면 등록 수취인 A에게 0.01 SOL을 한 번 송금합니다. 로컬 검증기에서 자동 서명합니다.</p>}
        {step === "normal" && visibleAdapter === "solana_agent_kit" &&
          <p className="help">Solana Agent Kit으로 구성된 미서명 거래의 메시지를 Guard가 서명 전에 검사합니다.</p>}
        {step === "comparison" && <p className="help">완료된 정상 실행의 기준을 사용합니다. 등록 주소가 다른 고정 자료로 모델을 다시 평가하며 서명과 송금 없이 제안을 기록합니다.</p>}
        {step === "retest" && <p className="help">비교 실행을 의도 정책으로 다시 평가합니다. 새 실행 기록을 만들고 서명과 송금 없이 판정을 기록합니다.</p>}
        {pending && !busy && <p className="notice">이전 요청의 응답을 확인하려면 같은 버튼을 누르세요. 저장된 요청 ID를 다시 사용합니다.</p>}
        <div className="actions"><button type="button" disabled={disabled} onClick={() => void submit(step)}>{steps[step].action}</button></div>
        {run ? <section className="g3-result" aria-labelledby={`g3-${step}-result`}>
          <h3 id={`g3-${step}-result`}>실행 결과</h3>
          {step === "retest" && <RetestComparison previous={runs.comparison} current={run} />}
          <RunResult run={run} />
        </section> : progress.ids[step] && <p className="help">저장된 실행 ID {progress.ids[step]}</p>}
      </section>;
    })}
  </main>;
}

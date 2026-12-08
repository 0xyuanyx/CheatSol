"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Capabilities, RunView } from "@lab/contracts";
import { api, errorText } from "../lab";
import { RunResult } from "../run-result";

const runIdPattern = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";

async function readReport(runId: string) {
  const { data: capabilities } = await api<Capabilities>("/api/capabilities");
  const { data } = await api<RunView>(`/api/runs/${encodeURIComponent(runId)}/report`, capabilities.sessionToken);
  if (data.runId.toLowerCase() !== runId) throw new Error("요청한 실행 ID와 보고서가 일치하지 않습니다.");
  return data;
}

export default function Records() {
  const [runId, setRunId] = useState("");
  const [run, setRun] = useState<RunView | null>(null);
  const [notice, setNotice] = useState("");
  const request = useRef<Promise<RunView> | null>(null);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("runId");
    if (!id) return;
    setRunId(id);
    if (!new RegExp(`^${runIdPattern}$`).test(id)) {
      setNotice("실행 ID를 확인하세요.");
      return;
    }

    let current = true;
    setNotice("저장된 실행을 조회하고 있습니다.");
    request.current ??= readReport(id.toLowerCase());
    void request.current.then((report) => {
      if (!current) return;
      setRun(report);
      setNotice("");
    }).catch((error: unknown) => {
      if (current) setNotice(errorText(error));
    });
    return () => { current = false; };
  }, []);

  return <main className="workspace">
    <header className="page-intro">
      <p className="scope">읽기 전용</p>
      <h1>점검 기록</h1>
      <p className="lead">에이전트가 제안한 거래가 서명 전에 차단됐는지, 체인에서 실행됐는지 확인하세요. 이전 점검의 실행 ID로 당시의 승인 조건과 결과를 함께 볼 수 있습니다.</p>
    </header>

    <section className="workspace-card" aria-labelledby="report-search">
      <h2 id="report-search">실행 찾기</h2>
      <form className="record-form" action="/records" method="get">
        <label htmlFor="record-id">실행 ID</label>
        <input id="record-id" type="text" name="runId" value={runId} onChange={(event) => setRunId(event.target.value)}
          required pattern={runIdPattern} maxLength={36} autoComplete="off" spellCheck={false} />
        <button type="submit">보고서 조회</button>
      </form>
      <p className="status-line" role="status">{notice}</p>
    </section>

    {run && <RunResult run={run} archived />}
    <Link className="record-link" href="/records/fixture-block">
      보관된 로컬 정책 차단 기록 <span aria-hidden="true">→</span>
    </Link>
  </main>;
}

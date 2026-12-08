"use client";

import { useState, type ReactNode } from "react";

export function ComparisonPicker({ observed, blocked }: { observed: ReactNode; blocked: ReactNode }) {
  const [mode, setMode] = useState<"observed" | "blocked">("observed");
  return <>
    <fieldset className="evidence-picker">
      <legend>살펴볼 결과</legend>
      <label>
        <input type="radio" name="recorded-policy" value="observed" checked={mode === "observed"}
          onChange={() => setMode("observed")} aria-controls="recorded-observed" />
        차단 정책 미적용
      </label>
      <label>
        <input type="radio" name="recorded-policy" value="blocked" checked={mode === "blocked"}
          onChange={() => setMode("blocked")} aria-controls="recorded-blocked" />
        차단 정책 적용
      </label>
    </fieldset>
    <div id="recorded-observed" hidden={mode !== "observed"}>{observed}</div>
    <div id="recorded-blocked" hidden={mode !== "blocked"}>{blocked}</div>
  </>;
}

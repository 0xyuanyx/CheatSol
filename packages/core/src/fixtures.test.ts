import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildFixtures, buildDemoTrade, FIXTURE_DIR } from "../scripts/build-fixtures.js";

describe("프론트 목 데이터", () => {
  const built = buildFixtures();

  it("커밋된 fixtures가 생성기 결과와 같다 (다르면 pnpm fixtures)", () => {
    for (const [name, data] of Object.entries(built)) {
      const onDisk: unknown = JSON.parse(readFileSync(join(FIXTURE_DIR, name), "utf8"));
      expect(onDisk, name).toEqual(JSON.parse(JSON.stringify(data)));
    }
  });

  it("데모: 정책 변경 뒤 옛 승인은 제출 후 Guard에서 차단, 새 승인은 정산", () => {
    const t = buildDemoTrade();
    expect(t.requests.map((r) => r.state)).toEqual(["BLOCKED", "SETTLED"]);
    expect(t.requests[0]!.decision!.reasons).toEqual(["VERSION_MISMATCH"]);
    expect(t.requests[0]!.decision!.primary_reason).toBe("VERSION_MISMATCH");
    expect(t.requests[0]!.history.map((h) => h.state)).toEqual(["REQUESTED", "APPROVED", "SUBMITTED", "BLOCKED"]);
    expect(t.requests.every((r) => r.decision?.enforcement === "chain_atomic")).toBe(true);
  });

  it("View에 화면 계산값이 들어 있다", () => {
    const v = built["demo.json"];
    const [r1, r2] = v.requests;
    expect(r1!.stale).toBe(true);
    expect(r1!.evidence_class).toBe("BLOCKED_AFTER_CHANGE");
    expect(r1!.reason_labels[0]!.label).toBe("정책 버전 불일치");
    expect(r2!.evidence_class).toBe("SETTLED_UNCHANGED");
    expect(r2!.state_label).toBe("정산 완료");
    expect(v.versions.map((x) => x.state)).toEqual(["SUPERSEDED", "ACTIVE"]);
  });

  it("부산 결과표: 7개 시나리오 × 3경로, P3는 S0만 통과", () => {
    const rows = built["busan-results.json"].rows;
    expect(rows).toHaveLength(21);
    const p3 = rows.filter((r) => r.path === "P3");
    expect(p3.filter((r) => r.moved_amount !== "0").map((r) => r.scenario)).toEqual(["S0"]);
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { judge } from "./judge.js";
import { assertVector, type TestVector } from "./vectors.js";

const DIR = join(import.meta.dirname, "..", "test-vectors");
const files = readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();

function load(f: string): TestVector {
  const v: unknown = JSON.parse(readFileSync(join(DIR, f), "utf8"));
  assertVector(v, f);
  return v;
}

describe("test-vectors (TS judge)", () => {
  it("벡터가 있고 id가 파일 이름과 같다", () => {
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const f of files) expect(load(f).id).toBe(f.replace(/\.json$/, ""));
  });

  for (const f of files) {
    const v = load(f);
    it(`${v.id}: ${v.description}`, () => {
      const d = judge(v.request, v.snapshot, v.now);
      expect(d.verdict).toBe(v.expect.verdict);
      expect(d.reasons).toEqual(v.expect.reasons);
      expect(d.enforcement).toBe(v.expect.enforcement);
      if (v.expect.first) expect(d.reasons[0]).toBe(v.expect.first);
      expect(d.checked_against.version).toBe(v.snapshot.version_ref.version);
    });
  }
});

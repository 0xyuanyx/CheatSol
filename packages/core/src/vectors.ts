// 테스트 벡터 형식. 규칙의 원본은 packages/core/test-vectors/*.json 이고,
// TS judge와 Rust Guard가 같은 파일을 읽어 통과해야 한다.

import { isReasonCode, type ReasonCode } from "./reasons.js";
import type { Chain, Clock, Enforcement, PolicySnapshot, SettlementRequest } from "./schema.js";

export interface TestVector {
  id: string;
  description: string;
  /** 이 벡터를 통과해야 하는 구현. solana = Rust Guard. TS judge는 전부. */
  applies_to: Chain[];
  request: SettlementRequest;
  snapshot: PolicySnapshot;
  now: Clock;
  expect: {
    verdict: "APPROVE" | "BLOCK";
    /** 걸린 사유 전부 (REASON_CODES 순서) */
    reasons: ReasonCode[];
    /** 첫 오류만 돌려주는 구현(Rust Guard)이 내야 할 코드 = reasons[0] */
    first?: ReasonCode;
    enforcement: Enforcement;
  };
}

export class VectorFormatError extends Error {}

/** 최소 형식 검사. 필드가 빠진 벡터가 조용히 통과하지 않게 한다. */
export function assertVector(x: unknown, file = "?"): asserts x is TestVector {
  const v = x as Partial<TestVector>;
  const fail = (m: string) => {
    throw new VectorFormatError(`${file}: ${m}`);
  };
  if (!v || typeof v !== "object") fail("객체가 아님");
  if (typeof v.id !== "string") fail("id 없음");
  if (!Array.isArray(v.applies_to) || v.applies_to.length === 0) fail("applies_to 없음");
  if (!v.request || !v.snapshot || !v.now || !v.expect) fail("request/snapshot/now/expect 중 빠진 것");
  const e = v.expect!;
  if (e.verdict !== "APPROVE" && e.verdict !== "BLOCK") fail("expect.verdict");
  if (!Array.isArray(e.reasons) || !e.reasons.every(isReasonCode)) fail("expect.reasons에 모르는 코드");
  if (e.verdict === "APPROVE" && e.reasons.length) fail("APPROVE인데 reasons 있음");
  if (e.verdict === "BLOCK" && !e.reasons.length) fail("BLOCK인데 reasons 없음");
  if (e.verdict === "BLOCK" && e.first !== e.reasons[0]) fail("expect.first는 reasons[0]이어야 함");
}

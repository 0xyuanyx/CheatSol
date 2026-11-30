import { describe, expect, it } from "vitest";
import { AmountError, addAmount, cmpAmount, isAmount } from "./amount.js";

describe("amount", () => {
  it("형식", () => {
    for (const ok of ["0", "800", "0.25", "1000.000001"]) expect(isAmount(ok)).toBe(true);
    for (const bad of ["", "-1", "01", "1.", ".5", "8e2", "1,000", " 1"]) expect(isAmount(bad)).toBe(false);
  });
  it("비교: 끝자리 0은 같은 값", () => {
    expect(cmpAmount("800", "800.00")).toBe(0);
    expect(cmpAmount("0.1", "0.09")).toBe(1);
    expect(cmpAmount("999.999999", "1000")).toBe(-1);
  });
  it("덧셈은 정확하다", () => {
    expect(addAmount("0.1", "0.2")).toBe("0.3");
    expect(addAmount("5.5", "4.5")).toBe("10");
    expect(addAmount("2500", "1000")).toBe("3500");
    expect(addAmount("0", "0.000001")).toBe("0.000001");
  });
  it("잘못된 값은 오류", () => {
    expect(() => cmpAmount("1", "abc")).toThrow(AmountError);
  });
});

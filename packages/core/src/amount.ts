// 10진 문자열 금액 비교. 부동소수점을 쓰지 않는다.

import type { Amount } from "./schema.js";

const RE = /^(0|[1-9]\d*)(\.\d+)?$/;

export class AmountError extends Error {
  constructor(value: unknown) {
    super(`금액 형식 오류: ${JSON.stringify(value)} (예: "800", "0.25")`);
    this.name = "AmountError";
  }
}

export function isAmount(x: unknown): x is Amount {
  return typeof x === "string" && RE.test(x);
}

function parse(a: Amount): { int: bigint; scale: number } {
  if (!isAmount(a)) throw new AmountError(a);
  const [i, f = ""] = a.split(".");
  return { int: BigInt(i! + f), scale: f.length };
}

function align(a: Amount, b: Amount): [bigint, bigint] {
  const pa = parse(a);
  const pb = parse(b);
  const s = Math.max(pa.scale, pb.scale);
  return [pa.int * 10n ** BigInt(s - pa.scale), pb.int * 10n ** BigInt(s - pb.scale)];
}

/** a < b → -1, a = b → 0, a > b → 1. "800"과 "800.00"은 같다. */
export function cmpAmount(a: Amount, b: Amount): -1 | 0 | 1 {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function addAmount(a: Amount, b: Amount): Amount {
  const pa = parse(a);
  const pb = parse(b);
  const s = Math.max(pa.scale, pb.scale);
  const sum = pa.int * 10n ** BigInt(s - pa.scale) + pb.int * 10n ** BigInt(s - pb.scale);
  if (s === 0) return sum.toString();
  const str = sum.toString().padStart(s + 1, "0");
  const out = `${str.slice(0, -s)}.${str.slice(-s)}`.replace(/\.?0+$/, "");
  return out === "" ? "0" : out;
}

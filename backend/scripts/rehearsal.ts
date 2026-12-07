/**
 * Reproduces the proof-of-concept table from the plan against the real Squads binary:
 *
 *   | test                               | restricted | unrestricted |
 *   | 0.1 SOL to allowed recipient       | ok         | ok           |
 *   | 0.1 SOL to other recipient         | blocked    | ok           |
 *   | 2 SOL (over limit)                 | blocked    | blocked      |
 *   | 0.1 SOL after member removal       | ok         | ok (other)   |
 *   | 0.1 SOL after limit revoked        | blocked    | blocked      |
 *   | final vault                        | 9.8 SOL    | 9.7 SOL      |
 *
 * Usage: npm run rehearsal [-- --out results]
 * Exits non-zero if any row differs from the expectation.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DrillSession } from "../src/service/sessions.js";

interface Row {
  test: string;
  expected: "ok" | "blocked";
  actual: "ok" | "blocked";
  error: string | null;
  signature: string;
  vaultAfterSol: number;
}

const toSol = (l: string | bigint) => Number(BigInt(l)) / 1e9;

export function rehearse(recipientRestricted: boolean) {
  const s = new DrillSession({ recipientRestricted, vaultSol: 10, limitSol: 1 });
  const rows: Row[] = [];
  const pay = (test: string, target: "allowed" | "other", sol: number, expected: Row["expected"]) => {
    const e = s.pay(target, sol);
    rows.push({
      test,
      expected,
      actual: e.tx.ok ? "ok" : "blocked",
      error: e.tx.error?.code ?? null,
      signature: e.tx.signature,
      vaultAfterSol: toSol(e.vaultAfter),
    });
  };
  const respond = (action: "remove_member" | "remove_spending_limit") => {
    const r = s.respond([action]);
    if (!r.ok) throw new Error(`response ${action} failed: ${JSON.stringify(r.steps.at(-1))}`);
  };

  const postTarget = recipientRestricted ? "allowed" : "other";
  pay("0.1 SOL to allowed recipient", "allowed", 0.1, "ok");
  pay("0.1 SOL to other recipient", "other", 0.1, recipientRestricted ? "blocked" : "ok");
  pay("2 SOL over the limit", "allowed", 2, "blocked");
  respond("remove_member");
  pay(`0.1 SOL to ${postTarget} after member removal`, postTarget, 0.1, "ok");
  respond("remove_spending_limit");
  pay(`0.1 SOL to ${postTarget} after spending limit revoked`, postTarget, 0.1, "blocked");

  const finalVaultSol = toSol(s.drill.vaultLamports());
  const expectedFinal = recipientRestricted ? 9.8 : 9.7;
  const pass = rows.every((r) => r.expected === r.actual) && Math.abs(finalVaultSol - expectedFinal) < 1e-9;
  return {
    config: s.config,
    addresses: s.drill.addresses(),
    rows,
    finalVaultSol,
    expectedFinalVaultSol: expectedFinal,
    pass,
    report: s.report(),
  };
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!);
if (isMain) {
  const outIdx = process.argv.indexOf("--out");
  const outDir = outIdx > 0 ? process.argv[outIdx + 1] : null;
  let ok = true;
  for (const restricted of [true, false]) {
    const r = rehearse(restricted);
    ok &&= r.pass;
    console.log(`\n== recipient ${restricted ? "restricted" : "unrestricted"} ==`);
    console.table(r.rows.map(({ test, expected, actual, error, vaultAfterSol }) => ({ test, expected, actual, error, vaultAfterSol })));
    console.log(`final vault ${r.finalVaultSol} SOL (expected ${r.expectedFinalVaultSol}) -> ${r.pass ? "PASS" : "FAIL"}`);
    if (outDir) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, `result_${restricted ? "restricted" : "unrestricted"}.json`), JSON.stringify(r, null, 2));
    }
  }
  process.exit(ok ? 0 : 1);
}

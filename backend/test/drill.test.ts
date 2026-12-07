import { test } from "node:test";
import assert from "node:assert/strict";
import { rehearse } from "../scripts/rehearsal.js";
import { DrillSession } from "../src/service/sessions.js";

for (const restricted of [true, false]) {
  test(`plan PoC table reproduces (recipient ${restricted ? "restricted" : "unrestricted"})`, () => {
    const r = rehearse(restricted);
    for (const row of r.rows) assert.equal(row.actual, row.expected, row.test);
    assert.equal(r.finalVaultSol, restricted ? 9.8 : 9.7);
    assert.equal(r.report.outcome, "revoked_unverified");
    assert.ok(r.report.findings.some((f) => f.code === "LIMIT_USED_AFTER_MEMBER_REMOVAL"));
  });
}

test("member removal only -> partial, verify shows remaining limit", () => {
  const s = new DrillSession({ recipientRestricted: false });
  assert.equal(s.respond(["remove_member"]).ok, true);
  const v = s.verify(0.1);
  assert.equal(v.blocked, false);
  assert.equal(v.contained, false);
  assert.equal(v.remainingAccess.isMember, false);
  assert.ok(v.remainingAccess.spendingLimit);
  const rep = s.report();
  assert.equal(rep.outcome, "partial");
  assert.ok(rep.findings.some((f) => f.code === "SPENDING_LIMIT_STILL_ACTIVE"));
  assert.equal(rep.vault.paidAfterMemberRemovalLamports, String(2 * 100_000_000)); // both verify attempts paid
});

test("full response in one proposal, verified -> contained, no funds lost", () => {
  const s = new DrillSession({ recipientRestricted: true });
  const r = s.respond(["remove_member", "remove_spending_limit"]);
  assert.equal(r.ok, true);
  const v = s.verify();
  assert.equal(v.contained, true);
  assert.deepEqual(v.attempts.map((a) => a.tx.ok), [false, false]);
  const rep = s.report();
  assert.equal(rep.outcome, "contained");
  assert.equal(rep.vault.currentLamports, rep.vault.initialLamports);
});

test("one admin approval is not enough; execute fails on chain", () => {
  const s = new DrillSession({});
  const p = s.propose(["remove_member"], "admin1");
  assert.equal(p.tx.ok, true);
  assert.equal(s.approve(p.proposalIndex, "admin1").tx.ok, true);
  const e = s.execute(p.proposalIndex, "admin1");
  assert.equal(e.tx.ok, false);
  assert.ok(e.tx.error);
  assert.equal(s.access().isMember, true);
  // automation key cannot vote
  assert.equal(s.approve(p.proposalIndex, "automation").tx.ok, false);
  assert.equal(s.approve(p.proposalIndex, "admin2").tx.ok, true);
  assert.equal(s.execute(p.proposalIndex, "admin2").tx.ok, true);
  assert.equal(s.access().isMember, false);
});

test("reset gives a fresh chain and keeps previous report", () => {
  const s = new DrillSession({});
  s.pay("allowed", 0.5);
  s.reset({ recipientRestricted: false });
  assert.equal(s.attempt, 2);
  assert.equal(s.history.length, 1);
  assert.equal(s.config.recipientRestricted, false);
  assert.equal(s.drill.vaultLamports(), 10_000_000_000n);
  assert.equal(s.events.length, 0);
});

test("timing and replay comparison across attempts", () => {
  const s = new DrillSession({ recipientRestricted: false });
  s.respond(["remove_member"]);
  s.verify();
  s.reset();
  s.respond(["remove_member", "remove_spending_limit"]);
  s.verify();
  const rep = s.report();
  assert.equal(rep.outcome, "contained");
  assert.ok(rep.timing.msToFirstResponse !== null && rep.timing.msToFirstResponse >= 0);
  assert.ok(rep.timing.msToVerified! >= rep.timing.msToAllRevoked!);
  const rows = s.compare();
  assert.deepEqual(rows.map((r) => r.attempt), [1, 2]);
  assert.deepEqual(rows.map((r) => r.outcome), ["partial", "contained"]);
  assert.equal(rows[0].paidAfterMemberRemovalLamports, "200000000");
  assert.equal(rows[1].paidOutLamports, "0");
  assert.ok(rows[0].critical.includes("SPENDING_LIMIT_STILL_ACTIVE"));
  assert.equal(rows[1].msToVerified, rep.timing.msToVerified);
});

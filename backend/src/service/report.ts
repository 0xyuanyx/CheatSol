/**
 * Debrief report, derived only from recorded transactions and current chain state.
 */
import type { DrillSession, DrillEvent, AutomationAccess } from "./sessions.js";

export type Outcome =
  /** Both permissions revoked and a verification attempt was blocked. */
  | "contained"
  /** Both permissions revoked, but nobody verified it with a payment attempt. */
  | "revoked_unverified"
  /** Only one of the two permissions was revoked. */
  | "partial"
  /** Nothing revoked yet. */
  | "open";

export interface Finding {
  code: string;
  severity: "critical" | "warning" | "info" | "good";
  message: string;
  /** Events (by seq) that back this finding. */
  evidence: number[];
}

export interface Report {
  sessionId: string;
  attempt: number;
  config: DrillSession["config"];
  outcome: Outcome;
  checks: {
    memberRemoved: boolean;
    spendingLimitRevoked: boolean;
    verifiedAfterResponse: boolean;
  };
  remainingAccess: AutomationAccess;
  vault: {
    initialLamports: string;
    currentLamports: string;
    /** Lamports moved out by successful automation-key payments. */
    paidOutLamports: string;
    /** Of those, paid while the key was no longer a member (the "I thought I removed it" gap). */
    paidAfterMemberRemovalLamports: string;
  };
  responseOrder: { seq: number; actions: string[]; signature: string }[];
  /** Wall-clock timing of the response, measured from when the incident was presented. */
  timing: {
    startedAt: string;
    firstResponseAt: string | null;
    allRevokedAt: string | null;
    verifiedAt: string | null;
    msToFirstResponse: number | null;
    msToAllRevoked: number | null;
    msToVerified: number | null;
  };
  findings: Finding[];
  timeline: DrillEvent[];
}

type Payment = Extract<DrillEvent, { kind: "payment" }>;
type Execute = Extract<DrillEvent, { kind: "execute" }>;

export function buildReport(s: DrillSession): Report {
  const access = s.access();
  const payments = s.events.filter((e): e is Payment => e.kind === "payment");
  const executed = s.events.filter((e): e is Execute => e.kind === "execute" && e.tx.ok);
  const lastResponseSeq = executed.length ? executed[executed.length - 1].seq : 0;

  const memberRemoved = !access.isMember;
  const spendingLimitRevoked = !access.spendingLimit;
  const verifies = payments.filter((p) => p.source === "verify" && p.seq > lastResponseSeq);
  const verifiedAfterResponse = memberRemoved && spendingLimitRevoked && verifies.length > 0 && verifies.every((v) => !v.tx.ok);

  const outcome: Outcome =
    memberRemoved && spendingLimitRevoked
      ? verifiedAfterResponse
        ? "contained"
        : "revoked_unverified"
      : memberRemoved || spendingLimitRevoked
        ? "partial"
        : "open";

  const okPayments = payments.filter((p) => p.tx.ok);
  const delta = (p: Payment) => BigInt(p.vaultBefore) - BigInt(p.vaultAfter);
  const paidOut = okPayments.reduce((a, p) => a + delta(p), 0n);
  const afterRemoval = okPayments.filter((p) => !p.accessBefore.isMember);
  const paidAfterRemoval = afterRemoval.reduce((a, p) => a + delta(p), 0n);

  const findings: Finding[] = [];
  const seqs = (xs: DrillEvent[]) => xs.map((x) => x.seq);

  if (afterRemoval.length)
    findings.push({
      code: "LIMIT_USED_AFTER_MEMBER_REMOVAL",
      severity: "critical",
      message: "멤버 명단에서 제거한 뒤에도 남아 있던 지출 한도로 지급이 실행됐습니다. 멤버 권한과 지출 권한은 따로 회수해야 합니다.",
      evidence: seqs(afterRemoval),
    });
  if (memberRemoved && !spendingLimitRevoked)
    findings.push({
      code: "SPENDING_LIMIT_STILL_ACTIVE",
      severity: "critical",
      message: "자동화 키가 멤버에서는 빠졌지만 Spending Limit이 아직 남아 있습니다.",
      evidence: [],
    });
  if (!memberRemoved)
    findings.push({
      code: "MEMBER_NOT_REMOVED",
      severity: spendingLimitRevoked ? "warning" : "critical",
      message: "자동화 키가 아직 공동 지갑 멤버입니다. 이미 승인된 거래를 실행할 수 있습니다.",
      evidence: [],
    });
  if (memberRemoved && spendingLimitRevoked && !verifiedAfterResponse)
    findings.push({
      code: "NOT_VERIFIED",
      severity: "warning",
      message: "권한은 모두 회수됐지만, 마지막 대응 이후 기존 키로 지급이 막히는지 확인하지 않았습니다.",
      evidence: [],
    });
  if (verifiedAfterResponse)
    findings.push({
      code: "VERIFIED_BLOCKED",
      severity: "good",
      message: "대응 후 기존 자동화 키의 지급 시도가 모두 거절됐습니다.",
      evidence: seqs(verifies),
    });

  const byError = (code: string) => payments.filter((p) => p.tx.error?.code === code);
  const destBlocks = byError("InvalidDestination");
  if (destBlocks.length)
    findings.push({
      code: "DESTINATION_RESTRICTION_WORKED",
      severity: "good",
      message: "허용 수취인 제한이 작동해 다른 주소로의 지급을 막았습니다.",
      evidence: seqs(destBlocks),
    });
  const amountBlocks = byError("SpendingLimitExceeded");
  if (amountBlocks.length)
    findings.push({
      code: "AMOUNT_LIMIT_WORKED",
      severity: "good",
      message: "지출 한도를 넘는 지급이 거절됐습니다. 전체 금고가 아니라 남은 한도까지만 노출됐습니다.",
      evidence: seqs(amountBlocks),
    });
  if (!s.config.recipientRestricted && okPayments.some((p) => p.target === "other"))
    findings.push({
      code: "NO_DESTINATION_RESTRICTION",
      severity: "warning",
      message: "수취인 제한이 없어 임의 주소로 지급이 가능했습니다. 허용 수취인을 지정하면 노출 범위가 줄어듭니다.",
      evidence: seqs(okPayments.filter((p) => p.target === "other")),
    });
  const failedExec = s.events.filter((e) => e.kind === "execute" && !e.tx.ok);
  if (failedExec.length)
    findings.push({
      code: "EXECUTE_FAILED",
      severity: "info",
      message: "실행에 실패한 대응 제안이 있습니다. 승인 수가 부족했을 수 있습니다.",
      evidence: seqs(failedExec),
    });

  const start = s.startedAt.getTime();
  const since = (iso: string | null) => (iso ? new Date(iso).getTime() - start : null);
  const firstResponseAt = s.events.find((e) => e.kind === "propose")?.at ?? null;
  const allRevokedAt = memberRemoved && spendingLimitRevoked && executed.length ? executed[executed.length - 1].at : null;
  // verify() records two attempts per call; the check is complete after the first call's second attempt.
  const verifiedAt = verifiedAfterResponse ? verifies[Math.min(1, verifies.length - 1)].at : null;

  return {
    sessionId: s.id,
    attempt: s.attempt,
    config: s.config,
    outcome,
    checks: { memberRemoved, spendingLimitRevoked, verifiedAfterResponse },
    remainingAccess: access,
    vault: {
      initialLamports: s.initialVault.toString(),
      currentLamports: s.drill.vaultLamports().toString(),
      paidOutLamports: paidOut.toString(),
      paidAfterMemberRemovalLamports: paidAfterRemoval.toString(),
    },
    responseOrder: executed.map((e) => ({ seq: e.seq, actions: e.actions, signature: e.tx.signature })),
    timing: {
      startedAt: s.startedAt.toISOString(),
      firstResponseAt,
      allRevokedAt,
      verifiedAt,
      msToFirstResponse: since(firstResponseAt),
      msToAllRevoked: since(allRevokedAt),
      msToVerified: since(verifiedAt),
    },
    findings,
    timeline: s.events,
  };
}

export interface AttemptSummary {
  attempt: number;
  config: Report["config"];
  outcome: Outcome;
  responses: number;
  paidOutLamports: string;
  paidAfterMemberRemovalLamports: string;
  msToVerified: number | null;
  critical: string[];
  good: string[];
}

export function summarizeReport(r: Report): AttemptSummary {
  return {
    attempt: r.attempt,
    config: r.config,
    outcome: r.outcome,
    responses: r.responseOrder.length,
    paidOutLamports: r.vault.paidOutLamports,
    paidAfterMemberRemovalLamports: r.vault.paidAfterMemberRemovalLamports,
    msToVerified: r.timing.msToVerified,
    critical: r.findings.filter((f) => f.severity === "critical").map((f) => f.code),
    good: r.findings.filter((f) => f.severity === "good").map((f) => f.code),
  };
}

import { randomUUID } from "node:crypto";
import type { RunView } from "@lab/contracts";

export type PersistRun = (view: RunView, signature?: string) => void;

export function recordEvent(view: RunView, type: string, data: Record<string, unknown> = {}) {
  const eventId = randomUUID();
  view.events.push({
    eventId, runId: view.runId, sequence: view.events.length + 1, timestamp: new Date().toISOString(), type, data: structuredClone(data),
    ...(view.proposal && { proposalId: view.proposal.proposalId }),
    ...(view.walletRequest && { walletRequestId: view.walletRequest.walletRequestId }),
  });
  view.runRevision++;
  return eventId;
}


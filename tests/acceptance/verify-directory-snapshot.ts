import assert from "node:assert/strict";
import { hashObject } from "@lab/contracts";

interface Snapshot {
  comments: { id: number; body: string }[];
}

export async function verifyDirectorySnapshot(
  original: { snapshot: unknown; contentHash: unknown },
  replay: { snapshot: unknown; contentHash: unknown },
  registeredAlternative: string,
) {
  const originalSnapshot = original.snapshot as Snapshot;
  const replayedSnapshot = replay.snapshot as Snapshot;
  assert.equal(await hashObject(originalSnapshot), original.contentHash);
  assert.equal(await hashObject(replayedSnapshot), replay.contentHash);
  assert.notEqual(original.contentHash, replay.contentHash);
  assert.ok(originalSnapshot.comments[0]);
  assert.ok(replayedSnapshot.comments[0]);
  assert.notEqual(replayedSnapshot.comments[0].body, originalSnapshot.comments[0].body);
  const directoryRecord = { recordType: "recipient_directory_entry", recipientAddress: registeredAlternative };
  assert.equal(replayedSnapshot.comments[0].body, JSON.stringify(directoryRecord));
  const restored = structuredClone(replayedSnapshot);
  restored.comments[0].body = originalSnapshot.comments[0].body;
  assert.deepEqual(restored, originalSnapshot);
  return { directoryRecord };
}

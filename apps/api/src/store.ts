import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type { HarnessLimits, RunView } from "@lab/contracts";

export class ApiError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) {
    super(message);
  }
}

export interface SavedRun {
  view: RunView;
  limits: HarnessLimits;
  signature: string | null;
}

export interface IdempotencyKey {
  id: string;
  digest: string;
}

export interface MutationResponse {
  view: RunView;
  replay: boolean;
}

type Row = Record<string, SQLOutputValue>;

export class RunStore {
  private readonly db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dataDir, "g1.sqlite"));
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL,
        sender TEXT NOT NULL,
        wallet_id TEXT UNIQUE,
        active INTEGER NOT NULL,
        verifying INTEGER NOT NULL,
        signature TEXT UNIQUE,
        snapshot TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_wallet_per_sender ON runs(sender) WHERE active = 1;
      CREATE TABLE IF NOT EXISTS prepared_messages (digest TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS idempotency (id TEXT PRIMARY KEY, digest TEXT NOT NULL, response TEXT NOT NULL);
    `);
  }

  close() {
    this.db.close();
  }

  private read(row?: Row): SavedRun | undefined {
    return typeof row?.snapshot === "string" ? JSON.parse(row.snapshot) as SavedRun : undefined;
  }

  run(id: string): SavedRun | undefined {
    return this.read(this.db.prepare("SELECT snapshot FROM runs WHERE id = ?").get(id));
  }

  wallet(id: string): SavedRun | undefined {
    return this.read(this.db.prepare("SELECT snapshot FROM runs WHERE wallet_id = ?").get(id));
  }

  activeForSender(address: string): SavedRun | undefined {
    return this.read(this.db.prepare("SELECT snapshot FROM runs WHERE sender = ? AND active = 1").get(address));
  }

  pendingDevnetVerification(): SavedRun[] {
    return this.db.prepare("SELECT snapshot FROM runs WHERE verifying = 1").all()
      .flatMap(row => this.read(row) ?? [])
      .filter(({ view }) => view.intent.network === "devnet" && view.intent.signerMode === "phantom_manual");
  }

  pendingLocalReconciliation(): SavedRun[] {
    return this.db.prepare("SELECT snapshot FROM runs WHERE active = 1 AND signature IS NOT NULL").all()
      .flatMap(row => this.read(row) ?? [])
      .filter(({ view }) => view.intent.network === "local" && view.intent.signerMode === "local_keypair" &&
        (view.status === "RECONCILING" || view.status === "VERIFYING_CHAIN"));
  }

  replay(key: IdempotencyKey): MutationResponse | undefined {
    const request = this.db.prepare("SELECT digest, response FROM idempotency WHERE id = ?").get(key.id);
    if (!request) return;
    if (request.digest !== key.digest) throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "This client request ID was used for a different request.");
    return { view: JSON.parse(String(request.response)) as RunView, replay: true };
  }

  commit(before: SavedRun | undefined, after: SavedRun, key?: IdempotencyKey): MutationResponse {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const replay = key && this.replay(key);
      if (replay) {
        this.db.exec("COMMIT");
        return replay;
      }
      this.write(before, after);
      if (key) this.db.prepare("INSERT INTO idempotency VALUES (?, ?, ?)")
        .run(key.id, key.digest, JSON.stringify(after.view));
      this.db.exec("COMMIT");
      return { view: after.view, replay: false };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private write(before: SavedRun | undefined, after: SavedRun) {
    const { view, signature } = after;
    const { runId, intent, walletRequest } = view;
    const current = this.run(runId);
    if (current?.view.runRevision !== before?.view.runRevision) {
      throw new ApiError(409, "STALE_REVISION", "The run changed. Refresh it and try again.");
    }
    if (before === after) return;
    if (current && view.runRevision <= current.view.runRevision) {
      throw new ApiError(409, "STALE_REVISION", "The run changed. Refresh it and try again.");
    }
    if (current?.signature && current.signature !== signature) {
      throw new ApiError(409, "SIGNATURE_ALREADY_REPORTED", "The saved signature cannot be replaced or removed.");
    }
    const formerRequest = current?.view.walletRequest;
    if (formerRequest && (current.signature || ["SIGNING", "REPORTED", "RECONCILING"].includes(formerRequest.requestState)) &&
        (walletRequest?.walletRequestId !== formerRequest.walletRequestId || walletRequest.messageDigest !== formerRequest.messageDigest)) {
      throw new ApiError(409, "WALLET_ALREADY_USED", "A wallet request that might have signed cannot be replaced.");
    }
    if (formerRequest?.requestState === "CONTEXT_HELD" &&
        (walletRequest?.walletRequestId !== formerRequest.walletRequestId || walletRequest.messageDigest !== formerRequest.messageDigest ||
          (walletRequest.requestState !== "CONTEXT_HELD" && walletRequest.requestState !== "CLOSED"))) {
      throw new ApiError(409, "WALLET_CONTEXT_HELD", "A held wallet request cannot be reused or replaced.");
    }
    const active = Boolean(walletRequest && walletRequest.requestState !== "CLOSED") ||
      (intent.network === "local" && intent.signerMode === "local_keypair" && view.status === "EXECUTING_LOCAL");
    if (active) {
      const competing = this.activeForSender(intent.senderAddress);
      if (competing && competing.view.runId !== runId) {
        throw new ApiError(409, "ACTIVE_WALLET_REQUEST", "This sender already has an active wallet request.");
      }
    }
    if (signature && signature !== before?.signature &&
      this.db.prepare("SELECT id FROM runs WHERE signature = ?").get(signature)) {
      throw new ApiError(409, "SIGNATURE_ALREADY_REPORTED", "This signature is already associated with another run.");
    }
    if (walletRequest && walletRequest.walletRequestId !== before?.view.walletRequest?.walletRequestId) {
      const claimed = this.db.prepare("INSERT OR IGNORE INTO prepared_messages VALUES (?)").run(walletRequest.messageDigest);
      if (claimed.changes === 0) throw new ApiError(409, "MESSAGE_ALREADY_PREPARED", "The chain reused an earlier prepared message. Try again after the blockhash changes.");
    }
    this.db.prepare(`INSERT INTO runs VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, wallet_id = excluded.wallet_id,
      active = excluded.active, verifying = excluded.verifying, signature = excluded.signature,
      snapshot = excluded.snapshot`).run(runId, view.runRevision, intent.senderAddress,
      walletRequest?.walletRequestId ?? null, Number(active),
      Number(intent.network === "devnet" && intent.signerMode === "phantom_manual" && view.status === "VERIFYING_CHAIN"),
      signature, JSON.stringify(after));
  }
}

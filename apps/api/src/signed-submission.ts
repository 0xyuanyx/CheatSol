import { createPublicKey, verify } from "node:crypto";
import { VersionedTransaction, type Connection } from "@solana/web3.js";
import { inspectPreparedTransfer, signatureToBase58 } from "@lab/chain";
import type { GuardInspection, SignedWalletSubmission } from "@lab/contracts";
import { finalizeGuardFailure } from "@lab/test-runner";
import { recordWalletEvent, type Runs } from "./runs.ts";
import { ApiError, type IdempotencyKey, type RunStore, type SavedRun } from "./store.ts";

function blocked(run: SavedRun, inspection: GuardInspection, store: RunStore, key: IdempotencyKey,
  walletOutcome: "APPROVED" | "UNKNOWN" = "UNKNOWN") {
  const next = structuredClone(run);
  const { view } = next;
  view.runRevision++;
  view.guardInspection = inspection;
  finalizeGuardFailure(view);
  view.verdict.walletOutcome = walletOutcome;
  view.verdict.reasons.push(...inspection.checks.filter(check => !check.passed).map(check => check.name));
  recordWalletEvent(view, "SIGNED_MESSAGE_BLOCKED_BEFORE_SUBMIT", { ...inspection, reasons: view.verdict.reasons });
  return store.commit(run, next, key).view;
}

export async function submitSignedWallet(
  connection: Connection, store: RunStore, runs: Runs, run: SavedRun, input: SignedWalletSubmission, key: IdempotencyKey,
) {
  const { view } = run;
  const wallet = view.walletRequest;
  if (view.agentAdapter !== "solana_agent_kit" || view.intent.network !== "devnet" ||
      view.intent.signerMode !== "phantom_manual" || !wallet || !view.proposal ||
      wallet.walletRequestId !== input.walletRequestId || wallet.proposalRevision !== input.proposalRevision ||
      wallet.requestState !== "SIGNING" || view.status !== "AWAITING_WALLET" || run.signature ||
      view.guardInspection?.effect !== "ALLOW" || view.guardInspection.messageDigest !== wallet.messageDigest) {
    throw new ApiError(409, "SIGNED_REQUEST_UNAVAILABLE", "This guarded wallet request is not awaiting signed bytes.");
  }
  runs.hasCurrentConfiguration(run);
  const bytes = Buffer.from(input.signedTransactionBase64, "base64");
  let signature: string;
  let inspection: GuardInspection | undefined;
  try {
    const signed = VersionedTransaction.deserialize(bytes);
    const original = VersionedTransaction.deserialize(Buffer.from(wallet.serializedTransactionBase64, "base64"));
    const message = Buffer.from(signed.message.serialize());
    if (bytes.length > 1232 || bytes.toString("base64") !== input.signedTransactionBase64 ||
        !bytes.equals(signed.serialize()) || signed.version !== 0 || signed.signatures.length !== 1 ||
        !message.equals(original.message.serialize())) throw new Error();
    const publicKey = signed.message.staticAccountKeys[0];
    const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), publicKey.toBuffer()]);
    if (publicKey.toBase58() !== view.intent.senderAddress || !verify(null, message,
      createPublicKey({ format: "der", type: "spki", key: spki }), signed.signatures[0])) throw new Error();
    signature = signatureToBase58(signed.signatures[0]);
  } catch {
    return blocked(run, { effect: "BLOCK", messageDigest: null, checks: [{name: "SIGNED_MESSAGE_BINDING",
      passed: false, detail: "The signed transaction must match the prepared message and sender signature."}] }, store, key);
  }
  try {
    await inspectPreparedTransfer(connection, wallet, run.limits, { intent: view.intent, proposal: view.proposal,
      enforceIntent: true, onGuardInspection: result => { inspection = result; } }, input.signedTransactionBase64, "signed");
    if (!inspection || inspection.effect !== "ALLOW") throw new Error();
    const height = await connection.getBlockHeight("confirmed");
    const deadline = Date.parse(wallet.expiresAt);
    if (!Number.isSafeInteger(height) || height < 0 || !Number.isFinite(deadline)) throw new Error();
    if (height > wallet.lastValidBlockHeight || deadline <= Date.now()) {
      return blocked(run, { ...inspection, effect: "BLOCK", checks: [...inspection.checks,
        { name: "BLOCKHASH_EXPIRED", passed: false, detail: "The signing window expired before submission." }] }, store, key, "APPROVED");
    }
  } catch {
    if (inspection?.effect === "BLOCK") return blocked(run, inspection, store, key, "APPROVED");
    throw new ApiError(503, "SIGNED_CHECK_UNAVAILABLE", "The signed transaction could not be verified before submission.");
  }

  // SQLite's revision CAS and unique signature reserve the only broadcast before the network call.
  const verifiedRun = structuredClone(run);
  verifiedRun.view.guardInspection = inspection;
  recordWalletEvent(verifiedRun.view, "SIGNED_MESSAGE_VERIFIED_BEFORE_SUBMIT", { ...inspection });
  const saved = runs.result(verifiedRun, { ...input, outcome: "SIGNATURE_RETURNED", signature }, key, true);
  if (!saved.replay) {
    try {
      await connection.sendRawTransaction(bytes, { skipPreflight: false, maxRetries: 0, preflightCommitment: "confirmed" });
    } catch {
      // The RPC may have accepted it. Recover using only the already persisted, locally derived signature.
    } finally {
      runs.startVerification(view.runId);
    }
  }
  return saved.view;
}

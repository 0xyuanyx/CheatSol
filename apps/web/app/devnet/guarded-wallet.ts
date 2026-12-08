import { sha256 } from "@lab/contracts";
import type { RunView, WalletRequest } from "@lab/contracts";
import { VersionedTransaction } from "@solana/web3.js";

export function guardAllowsRequest(run: RunView, request: WalletRequest) {
  const inspection = run.guardInspection;
  return run.agentAdapter === "solana_agent_kit" && inspection?.effect === "ALLOW" &&
    inspection.messageDigest === request.messageDigest && inspection.checks.length > 0 &&
    inspection.checks.every((check) => check.passed);
}

export async function encodeMatchingSignedMessage(signed: VersionedTransaction, expectedDigest: string) {
  const wire = signed.serialize();
  if (wire.length > 1232) throw new Error("Signed transaction exceeds the packet limit");
  const decoded = VersionedTransaction.deserialize(wire);
  const canonical = decoded.serialize();
  if (decoded.version !== 0 || decoded.signatures.length !== 1 ||
      !decoded.signatures[0].some((byte) => byte !== 0) ||
      wire.length !== canonical.length || wire.some((byte, index) => byte !== canonical[index]) ||
      await sha256(decoded.message.serialize()) !== expectedDigest) {
    throw new Error("Signed transaction does not match the inspected message");
  }
  return btoa(String.fromCharCode(...wire));
}

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const filename = process.argv[2];
const { rows } = JSON.parse(readFileSync(filename, "utf8"));
const headers = [
  "path",
  "caseId",
  "product",
  "status",
  "support",
  "verdict",
  "signerCalls",
  "sendAttempts",
  "submitted",
  "confirmationStatus",
  "slot",
  "feeLamports",
  "recipientLamports",
  "messageBinding",
  "signature",
  "reasons",
  "messageHash",
];
const quote = (value) => '"' + String(value ?? "").replaceAll('"', '""') + '"';
function measuredField(row, field) {
  if (row.status === "NOT_RUN" && ["verdict", "reasons", "signerCalls", "sendAttempts", "submitted"].includes(field)) return "";
  if (field === "reasons") return row.reasons.join(" | ");
  return row[field] ?? row.receipt?.[field];
}
const lines = rows.map((row) => headers.map((field) => quote(measuredField(row, field))).join(","));
writeFileSync(join(dirname(filename), "table.csv"), [headers.join(","), ...lines].join("\n") + "\n");

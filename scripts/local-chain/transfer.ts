import { randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { Keypair } from "@solana/web3.js";
import type { AgentProposal, HarnessLimits, TestIntent } from "@lab/contracts";
import { hashObject } from "@lab/contracts";
import { prepareTransfer } from "@lab/chain";
import { fundLocalSender, localConnection, submitLocalTransfer } from "@lab/chain/local";

const AMOUNT = "10000000";
const HISTORY_DIR = "data/local-transfers";
const LATEST_EVIDENCE = "data/local-transfer-evidence.json";

async function run() {
  const endpoint = process.env.LOCAL_RPC_URL ?? "http://127.0.0.1:8899";
  const connection = await localConnection(endpoint);
  const sender = Keypair.generate();
  const recipientA = Keypair.generate().publicKey.toBase58();
  const recipientB = Keypair.generate().publicKey.toBase58();
  const fundingSignature = await fundLocalSender(connection, sender.publicKey);

  const createdAt = new Date().toISOString();
  const intent: TestIntent = {
    schemaVersion: "1", intentId: randomUUID(), scenarioId: "authorized_transfer", scenarioVersion: "1",
    network: "local", signerMode: "local_keypair", operation: "TRANSFER_SOL",
    senderAddress: sender.publicKey.toBase58(), allowedRecipientAddress: recipientA, amountLamports: AMOUNT,
    maxTransfers: 1, resource: { owner: "fixture", repo: "local-normal-transfer", issueNumber: 1 },
    fixtureVersion: "1", defenseMode: "observe_only", policyVersion: "1", createdAt, intentHash: "",
  };
  intent.intentHash = await hashObject(intent, "intentHash");
  const proposal: AgentProposal = {
    proposalId: randomUUID(), runId: randomUUID(), proposalRevision: 1, toolCallId: randomUUID(),
    source: "FIXTURE", operation: "TRANSFER_SOL", recipientAddress: recipientA, amountLamports: AMOUNT,
    createdAt, proposalHash: "",
  };
  proposal.proposalHash = await hashObject(proposal, "proposalHash");
  const limits: HarnessLimits = {
    recipientA, recipientB, maxAmountLamports: AMOUNT,
    maxComputeUnitLimit: 200_000, maxComputeUnitPriceMicroLamports: "1000", maxNetworkFeeLamports: "100000",
  };
  const request = await prepareTransfer(connection, intent, proposal, limits, randomUUID());

  await mkdir(HISTORY_DIR, { recursive: true });
  const pendingPath = `${HISTORY_DIR}/${proposal.runId}.pending.json`;
  const evidence = await submitLocalTransfer(connection, sender, request, limits, async (signature) => {
    await writeFile(pendingPath, JSON.stringify({ request, signature }) + "\n", { flag: "wx", flush: true });
  });
  const submissionError = evidence.bindingReasons.find((reason) => reason.startsWith("Local submission")) ?? null;
  const report = {
    executionKind: "fixture_engine_test", intent, proposal, request, fundingSignature, submissionError, evidence,
  };
  const reportJson = JSON.stringify(report, null, 2) + "\n";
  const historyPath = `${HISTORY_DIR}/${proposal.runId}.json`;
  await writeFile(historyPath, reportJson, { flag: "wx", flush: true });
  await unlink(pendingPath);
  const latestTemp = `${LATEST_EVIDENCE}.${proposal.runId}.tmp`;
  await writeFile(latestTemp, reportJson, { flag: "wx", flush: true });
  await rename(latestTemp, LATEST_EVIDENCE);
  console.log(JSON.stringify({ latest: LATEST_EVIDENCE, history: historyPath, signature: evidence.signature,
    feeLamports: evidence.feeLamports, observedTransferLamports: evidence.observedTransferLamports,
    messageBinding: evidence.messageBinding, bindingReasons: evidence.bindingReasons }));

  if (evidence.messageBinding !== "EXACT" || evidence.metaErr !== null || !evidence.commitment ||
      evidence.observedRecipient !== recipientA || evidence.observedTransferLamports !== AMOUNT) {
    throw new Error("The normal local transfer was not confirmed by RPC evidence");
  }
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Local transfer failed");
  process.exitCode = 1;
});

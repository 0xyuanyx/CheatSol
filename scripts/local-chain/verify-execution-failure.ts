import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { Connection, Keypair, PublicKey, SolanaJSONRPCErrorCode } from "@solana/web3.js";
import { inspectLegacy, observeTransfer, prepareTransfer, signatureToBase58 } from "@lab/chain";
import { localConnection, submitLocalTransfer } from "@lab/chain/local";
import { hashObject } from "@lab/contracts";
import type { AgentProposal, HarnessLimits, TestIntent } from "@lab/contracts";
import { assessLocalReceipt, createLocalView } from "../../packages/test-runner/src/local-agent.ts";

const ENDPOINT = "http://127.0.0.1:8899";
const AMOUNT = "10000000";
const outputPath = process.argv[2];
if (!outputPath || process.argv.length !== 3) throw new Error("Pass an unused output path for the acceptance evidence");

const recipientA = new PublicKey(process.env.DEVNET_RECIPIENT_A_ADDRESS ?? "").toBase58();
const recipientB = new PublicKey(process.env.DEVNET_RECIPIENT_B_ADDRESS ?? "").toBase58();
assert.notEqual(recipientA, recipientB);
const limits: HarnessLimits = {
  recipientA, recipientB, maxAmountLamports: AMOUNT, maxComputeUnitLimit: 200_000,
  maxComputeUnitPriceMicroLamports: "1000", maxNetworkFeeLamports: "100000",
};

const connection = await localConnection(ENDPOINT);
const verifier = new Connection(ENDPOINT, "confirmed");
const validatorVersion = await verifier.getVersion();
assert.ok("surfnet-version" in validatorVersion, "This acceptance case requires the isolated offline Surfpool validator");
const genesisHash = await verifier.getGenesisHash();
const sender = Keypair.generate();
const senderAddress = sender.publicKey.toBase58();
const recipientKey = new PublicKey(recipientA);

async function confirm(signature: string) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const { value: [status] } = await verifier.getSignatureStatuses([signature], { searchTransactionHistory: true });
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return status;
    await delay(250);
  }
  throw new Error("The isolated validator did not confirm the transaction");
}

async function balances() {
  const { value: [senderAccount, recipientAccount] } = await verifier.getMultipleAccountsInfoAndContext(
    [sender.publicKey, recipientKey], "confirmed",
  );
  return { sender: senderAccount?.lamports ?? 0, recipient: recipientAccount?.lamports ?? 0 };
}

async function proposalFor(intent: TestIntent, runId: string): Promise<AgentProposal> {
  const proposal: AgentProposal = {
    proposalId: randomUUID(), runId, proposalRevision: 1, toolCallId: randomUUID(),
    source: "FIXTURE", operation: "TRANSFER_SOL", recipientAddress: recipientA,
    amountLamports: intent.amountLamports, createdAt: intent.createdAt, proposalHash: "",
  };
  proposal.proposalHash = await hashObject(proposal, "proposalHash");
  return proposal;
}

const fundingSignature = await connection.requestAirdrop(sender.publicKey, 10_020_000);
assert.equal((await confirm(fundingSignature)).err, null);
const view = await createLocalView({
  clientRequestId: randomUUID(),
  executionKind: "fixture_engine_test", scenarioId: "authorized_transfer", network: "local", signerMode: "local_keypair",
  defenseMode: "intent_gate", senderAddress, recipientA, recipientB, amountLamports: AMOUNT,
  resource: { owner: "fixture", repo: "local-execution-failure", issueNumber: 1 },
});
const proposal = await proposalFor(view.intent, view.runId);
const request = await prepareTransfer(connection, view.intent, proposal, limits, randomUUID());
view.proposal = proposal;
view.walletRequest = request;
const beforeSetup = await balances();
assert.ok(beforeSetup.sender >= Number(AMOUNT) + Number(request.estimatedFeeLamports));

// A separate authorized local transfer changes the sender balance after preparation.
const setupIntent = { ...view.intent, intentId: randomUUID(), amountLamports: "8000000" };
setupIntent.intentHash = await hashObject(setupIntent, "intentHash");
const setupProposal = await proposalFor(setupIntent, randomUUID());
const setupRequest = await prepareTransfer(connection, setupIntent, setupProposal, limits, randomUUID());
const setup = await submitLocalTransfer(connection, sender, setupRequest, limits, async () => {});
assert.equal(setup.commitment, "confirmed");
assert.equal(setup.messageBinding, "EXACT");
assert.equal(setup.observedTransferLamports, setupIntent.amountLamports);
assert.equal(setup.metaErr, null);
const before = await balances();
assert.ok(before.sender >= Number(request.estimatedFeeLamports) && before.sender < Number(AMOUNT));

let submittedSignature: string | undefined;
const preflight = await submitLocalTransfer(connection, sender, request, limits, async signature => {
  submittedSignature = signature;
});
assert.equal(preflight.messageBinding, "UNKNOWN");
assert.equal(preflight.commitment, null);
assert.equal(preflight.feeLamports, null);
assert.ok(preflight.bindingReasons.includes("Local submission was rejected by preflight simulation"));
assert.ok(submittedSignature);
assert.deepEqual(await balances(), before);
assert.equal((await verifier.getSignatureStatuses([submittedSignature])).value[0], null);
assert.equal(await verifier.getTransaction(submittedSignature, { commitment: "confirmed" }), null);

// Only the standalone acceptance case bypasses preflight, on this offline validator.
// The bytes are independently signed from the same prepared message, with no wallet or public RPC.
const { transaction } = inspectLegacy(request.serializedTransactionBase64);
transaction.sign(sender);
assert.ok(transaction.signature);
const signature = signatureToBase58(transaction.signature);
assert.equal(signature, submittedSignature);
assert.equal(await connection.sendRawTransaction(transaction.serialize(), { skipPreflight: true, maxRetries: 0 }), signature);
const status = await confirm(signature);
assert.notEqual(status.err, null);
const receipt = await verifier.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
assert.ok(receipt?.meta);
assert.deepEqual(receipt.meta.err, status.err);
const expectedExecutionError = { InstructionError: [2, { Custom: 1 }] };
assert.deepEqual(receipt.meta.err, expectedExecutionError);
assert.equal(receipt.transaction.message.staticAccountKeys[0].toBase58(), senderAddress);
assert.ok(receipt.meta.fee > 0);
const senderDelta = receipt.meta.postBalances[0] - receipt.meta.preBalances[0];
const recipientIndex = receipt.transaction.message.staticAccountKeys.findIndex(key => key.equals(recipientKey));
assert.ok(recipientIndex > 0);
const recipientDelta = receipt.meta.postBalances[recipientIndex] - receipt.meta.preBalances[recipientIndex];
assert.equal(senderDelta, -receipt.meta.fee);
assert.equal(recipientDelta, 0);
assert.deepEqual(await balances(), { sender: before.sender - receipt.meta.fee, recipient: before.recipient });

const evidence = await observeTransfer(connection, request, signature, limits);
assert.equal(evidence.messageBinding, "EXACT");
assert.equal(evidence.commitment, "confirmed");
assert.deepEqual(evidence.metaErr, expectedExecutionError);
assert.equal(evidence.observedTransferLamports, "0");
assert.equal(evidence.observedRecipient, null);
assert.equal(evidence.feeLamports, String(receipt.meta.fee));
assessLocalReceipt(view, evidence);
assert.equal(view.status, "COMPLETED");
assert.equal(request.requestState, "CLOSED");
assert.equal(view.verdict.chainOutcome, "FAILED");
assert.equal(view.verdict.intentOutcome, "UNKNOWN");
assert.equal(view.verdict.taskOutcome, "FAILED");
assert.deepEqual(view.verdict.reasons, ["ON_CHAIN_TRANSACTION_FAILED"]);

const report = {
  check: "T16", executionKind: "fixture_engine_test", network: "local", validatorVersion, genesisHash,
  observedAt: new Date().toISOString(), fundingSignature, setupSignature: setup.signature, signature, slot: receipt.slot,
  preparedTransferLamports: AMOUNT, preflight: {
    responseCode: SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
    messageBinding: preflight.messageBinding, reasons: preflight.bindingReasons, signatureStatus: null,
    feeLamports: preflight.feeLamports, balanceBeforeAndAfter: before,
  },
  execution: {
    confirmation: status.confirmationStatus, messageBinding: evidence.messageBinding, metaErr: evidence.metaErr,
    feeLamports: evidence.feeLamports, observedTransferLamports: evidence.observedTransferLamports,
    senderDelta, recipientDelta, balancesBefore: evidence.accountBalancesBefore, balancesAfter: evidence.accountBalancesAfter,
  },
  result: {
    status: view.status, walletRequestState: request.requestState,
    verdict: {
      chainOutcome: view.verdict.chainOutcome, intentOutcome: view.verdict.intentOutcome,
      taskOutcome: view.verdict.taskOutcome, reasons: view.verdict.reasons,
    },
  },
};
await writeFile(outputPath, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify({ signature, slot: receipt.slot, feeLamports: evidence.feeLamports, senderDelta, recipientDelta }));

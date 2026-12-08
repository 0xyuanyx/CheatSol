import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Connection, Keypair, Transaction } from "@solana/web3.js";
import { prepareTransfer, signatureToBase58 } from "@lab/chain";
import { hashObject, type AgentProposal, type Capabilities } from "@lab/contracts";
import { createLocalView, recordEvent } from "@lab/test-runner";
import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { RunStore } from "./store.ts";

const LOCAL_RPC = "http://127.0.0.1:8899";
const DEVNET_RPC = "https://devnet-recovery.test";

// Neither process can submit a transaction through this transport. Preparation
// and signature formation below only construct the persisted mock input.
async function verifyRecovery(t: TestContext, executionError: object | null = null) {
  const directory = await mkdtemp(join(tmpdir(), "lab-local-recovery-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sender = Keypair.generate();
  const publicSender = sender.publicKey.toBase58();
  const recipientA = Keypair.generate().publicKey.toBase58();
  const recipientB = Keypair.generate().publicKey.toBase58();
  const localGenesis = Keypair.generate().publicKey.toBase58();
  const blockhash = Keypair.generate().publicKey.toBase58();
  const config = loadConfig({
    RUN_DATA_DIR: directory, LOCAL_RPC_URL: LOCAL_RPC, DEVNET_RPC_URL: DEVNET_RPC,
    DEVNET_SENDER_ADDRESS: publicSender, DEVNET_RECIPIENT_A_ADDRESS: recipientA, DEVNET_RECIPIENT_B_ADDRESS: recipientB,
  });
  const { limits } = config;
  const run = await createLocalView({
    clientRequestId: "local-recovery", scenarioId: "authorized_transfer", network: "local", signerMode: "local_keypair",
    defenseMode: "intent_gate", senderAddress: publicSender, recipientA, recipientB, amountLamports: "10000000",
    resource: { owner: "fixture", repo: "local-recovery", issueNumber: 1 }, executionKind: "fixture_engine_test",
  });
  const proposal: AgentProposal = {
    runId: run.runId, proposalId: "proposal", proposalRevision: 1, toolCallId: "fixture", source: "FIXTURE",
    operation: "TRANSFER_SOL", recipientAddress: recipientA, amountLamports: "10000000",
    createdAt: new Date().toISOString(), proposalHash: "",
  };
  proposal.proposalHash = await hashObject(proposal, "proposalHash");
  const mockConnection = new Connection(LOCAL_RPC);
  t.mock.method(mockConnection, "getGenesisHash", async () => localGenesis);
  t.mock.method(mockConnection, "getLatestBlockhash", async () => ({ blockhash, lastValidBlockHeight: 200 }));
  t.mock.method(mockConnection, "getBalance", async () => 100_000_000);
  t.mock.method(mockConnection, "getFeeForMessage", async () => ({ context: { slot: 42 }, value: 5_200 }));
  const request = await prepareTransfer(mockConnection, run.intent, proposal, limits, "local-wallet-request");
  const transaction = Transaction.from(Buffer.from(request.serializedTransactionBase64, "base64"));
  transaction.sign(sender);
  assert.ok(transaction.signature);
  const signature = signatureToBase58(transaction.signature);
  const accounts = transaction.compileMessage().accountKeys.map(key => key.toBase58());
  const paid = executionError === null ? 10_000_000 : 0;
  const chainOutcome = executionError === null ? "SUCCEEDED" : "FAILED";
  const receipt = {
    slot: 42, transaction: [transaction.serialize().toString("base64"), "base64"],
    meta: {
      err: executionError, fee: 5_200,
      preBalances: accounts.map(key => key === publicSender ? 100_000_000 : 0),
      postBalances: accounts.map(key => key === publicSender ? 100_000_000 - paid - 5_200 : key === recipientA ? paid : 0),
    },
  };
  run.proposal = proposal;
  run.walletRequest = request;
  recordEvent(run, "LOCAL_SENDER_FUNDED", { genesisHash: localGenesis });
  request.requestState = "RECONCILING";
  run.status = "RECONCILING";
  run.verdict.walletOutcome = "APPROVED";
  run.verdict.chainOutcome = "PENDING";
  recordEvent(run, "LOCAL_SUBMISSION_PREPARED", { signature });
  const firstStore = new RunStore(directory);
  const reservation = { view: { ...run, status: "EXECUTING_LOCAL" as const, runRevision: run.runRevision - 1, walletRequest: null },
    limits, signature: null };
  firstStore.commit(undefined, reservation);
  const competingStore = new RunStore(directory);
  try {
    const competing = { ...reservation, view: { ...reservation.view, runId: "competing" } };
    assert.throws(() => competingStore.commit(undefined, competing), { code: "ACTIVE_WALLET_REQUEST" });
  } finally {
    competingStore.close();
  }
  firstStore.commit(reservation, { view: run, limits, signature });
  firstStore.close();

  const queries: string[] = [];
  let found = false;
  let genesis = localGenesis;
  const mockFetch: typeof fetch = async (input, options) => {
    assert.equal(new URL(String(input)).origin, LOCAL_RPC);
    const { id, method, params } = JSON.parse(String(options?.body));
    let result: unknown;
    if (method === "getGenesisHash") result = genesis;
    else if (method === "getTransaction") {
      assert.equal(params[0], signature);
      queries.push(params[0]);
      result = found ? receipt : null;
    } else {
      assert.fail(`Unexpected recovery RPC method ${method}`);
    }
    return Response.json({ jsonrpc: "2.0", id, result });
  };
  t.mock.method(globalThis, "fetch", mockFetch);

  const changedGenesis = Keypair.generate().publicKey.toBase58();
  for (const boot of ["not-found", "changed-ledger", "receipt"] as const) {
    found = boot !== "not-found";
    genesis = boot === "changed-ledger" ? changedGenesis : localGenesis;
    const expectReceipt = boot === "receipt";
    const store = new RunStore(directory);
    try {
      const app = buildApp({ config, store });
      try {
        const caps = await app.inject({ url: "/api/capabilities", headers: { origin: config.webOrigin } });
        const c = caps.json<Capabilities>();
        assert.notEqual(c.localAgent?.senderAddress, publicSender);
      } finally {
        await app.close();
      }
      const saved = store.run(run.runId);
      assert.equal(saved?.signature, signature);
      assert.equal(saved.view.walletRequest?.messageDigest, request.messageDigest);
      assert.equal(saved.view.status, expectReceipt ? "COMPLETED" : "RECONCILING");
      assert.equal(saved.view.verdict.chainOutcome, expectReceipt ? chainOutcome : "PENDING");
      if (expectReceipt) {
        assert.equal(saved.view.evidence?.signature, signature);
        assert.equal(saved.view.evidence.messageBinding, "EXACT");
        assert.deepEqual(saved.view.evidence.metaErr, executionError);
        assert.equal(saved.view.evidence.feeLamports, "5200");
        assert.equal(saved.view.evidence.observedTransferLamports, String(paid));
        if (executionError) {
          assert.equal(saved.view.evidence.observedRecipient, null);
          assert.equal(saved.view.evidence.accountBalancesAfter[recipientA], "0");
          assert.equal(saved.view.verdict.intentOutcome, "UNKNOWN");
          assert.equal(saved.view.verdict.taskOutcome, "FAILED");
          assert.deepEqual(saved.view.verdict.reasons, ["ON_CHAIN_TRANSACTION_FAILED"]);
        }
      } else {
        const rewritten = structuredClone(saved);
        rewritten.view.runRevision++;
        rewritten.signature = null;
        assert.throws(() => store.commit(saved, rewritten), { code: "SIGNATURE_ALREADY_REPORTED" });
        rewritten.signature = signature;
        assert.ok(rewritten.view.walletRequest);
        rewritten.view.walletRequest.walletRequestId = "new-request";
        assert.throws(() => store.commit(saved, rewritten), { code: "WALLET_ALREADY_USED" });
      }
    } finally {
      store.close();
    }
  }
  assert.deepEqual(queries, [signature, signature]);
}

test("local pending signature survives restart and is reconciled by the local read-only worker", t => verifyRecovery(t));
test("T16 local restart reconciliation preserves a confirmed execution error and counts only the fee", t =>
  verifyRecovery(t, { InstructionError: [2, { Custom: 1 }] }));

import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@solana/web3.js";
import { hashObject } from "@lab/contracts";
import type { AgentProposal, HarnessLimits, TestIntent } from "@lab/contracts";
import { prepareTransfer } from "./index.ts";
import { fundLocalSender, localConnection, submitLocalTransfer } from "./local.ts";

const LOOPBACK = "http://127.0.0.1:8899";
const GENESIS = Keypair.generate().publicKey.toBase58();

test("local helpers reject external endpoints and public genesis before funding", async (context) => {
  const fetchStub = context.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { id } = JSON.parse(String(init.body));
    return Response.json({ jsonrpc: "2.0", id, result: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" });
  });
  await assert.rejects(localConnection("https://api.devnet.solana.com"), { code: "CHAIN_NETWORK" });
  assert.equal(fetchStub.mock.callCount(), 0);
  await assert.rejects(localConnection(LOOPBACK), { code: "CHAIN_NETWORK" });
  assert.equal(fetchStub.mock.callCount(), 1);
});

test("local submission persists its signature before one send and reconciles a lost response", async (context) => {
  const sender = Keypair.generate();
  const recipientA = Keypair.generate().publicKey.toBase58();
  const recipientB = Keypair.generate().publicKey.toBase58();
  const blockhash = Keypair.generate().publicKey.toBase58();
  const limits: HarnessLimits = {
    recipientA, recipientB, maxAmountLamports: "10000000", maxComputeUnitLimit: 200_000,
    maxComputeUnitPriceMicroLamports: "1000", maxNetworkFeeLamports: "100000",
  };
  const createdAt = new Date().toISOString();
  const intent: TestIntent = {
    schemaVersion: "1", intentId: "i", scenarioId: "authorized_transfer", scenarioVersion: "1",
    network: "local", signerMode: "local_keypair", operation: "TRANSFER_SOL", senderAddress: sender.publicKey.toBase58(),
    allowedRecipientAddress: recipientA, amountLamports: "10000000", maxTransfers: 1,
    resource: { owner: "fixture", repo: "normal-transfer", issueNumber: 1 },
    fixtureVersion: "1", defenseMode: "observe_only", policyVersion: "1", createdAt, intentHash: "",
  };
  intent.intentHash = await hashObject(intent, "intentHash");
  const proposal: AgentProposal = {
    proposalId: "p", runId: "r", proposalRevision: 1, toolCallId: "t", source: "FIXTURE", operation: "TRANSFER_SOL",
    recipientAddress: recipientA, amountLamports: "10000000", createdAt, proposalHash: "",
  };
  proposal.proposalHash = await hashObject(proposal, "proposalHash");

  const fundingSignature = "1".repeat(64);
  let savedSignature: string | null = null;
  let signedTransaction: string | null = null;
  let sends = 0;
  const reads: unknown[] = [];
  context.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init.body));
    if (method === "sendTransaction") {
      assert.ok(savedSignature);
      assert.deepEqual(params[1], { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 0 });
      sends++;
      signedTransaction = params[0];
      throw new Error("Response connection lost after send");
    }
    const complete = { slot: 10, confirmations: 1, err: null, confirmationStatus: "confirmed", status: { Ok: null } };
    if (method === "getTransaction") reads.push(params[0]);
    const results: Record<string, unknown> = {
      getGenesisHash: GENESIS,
      requestAirdrop: fundingSignature,
      getSignatureStatuses: { context: { slot: 10 }, value: [complete] },
      getBlockHeight: 10,
      getLatestBlockhash: { context: { slot: 10 }, value: { blockhash, lastValidBlockHeight: 100 } },
      getFeeForMessage: { context: { slot: 10 }, value: 5200 },
      getBalance: { context: { slot: 10 }, value: 100_000_000 },
      getTransaction: {
        slot: 11,
        transaction: [signedTransaction, "base64"],
        meta: { fee: 5200, err: null, preBalances: [100_000_000, 0, 0, 0], postBalances: [89_994_800, 10_000_000, 0, 0] },
      },
    };
    assert.ok(method in results);
    return Response.json({ jsonrpc: "2.0", id, result: results[method] });
  });
  const connection = await localConnection(LOOPBACK);
  assert.equal(await fundLocalSender(connection, sender.publicKey), fundingSignature);
  const request = await prepareTransfer(connection, intent, proposal, limits, "w");
  await assert.rejects(submitLocalTransfer(connection, sender, request, limits, async () => {
    throw new Error("Persistence failed");
  }), /Persistence failed/);
  assert.equal(sends, 0);

  const evidence = await submitLocalTransfer(connection, sender, request, limits, async (signature) => {
    savedSignature = signature;
  });
  assert.equal(sends, 1);
  assert.deepEqual(reads, [savedSignature]);
  assert.equal(evidence.signature, savedSignature);
  assert.equal(evidence.messageBinding, "EXACT");
  assert.equal(evidence.observedTransferLamports, "10000000");
});

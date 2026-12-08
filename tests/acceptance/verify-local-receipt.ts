import assert from "node:assert/strict";
import { ComputeBudgetProgram, Connection, SystemInstruction, SystemProgram, Transaction, type PublicKey } from "@solana/web3.js";
import { assertChainNetwork, assertRpcEndpoint } from "@lab/chain";
import { hashObject, sha256, type AgentProposal, type ChainEvidence, type TestIntent, type WalletRequest } from "@lab/contracts";

export async function verificationConnection(commitment: "confirmed" | "finalized" = "confirmed") {
  const endpoint = process.env.LOCAL_RPC_URL ?? "http://127.0.0.1:8899";
  assertRpcEndpoint(endpoint, "local");
  const connection = new Connection(endpoint, {
    commitment,
    disableRetryOnRateLimit: true,
    fetch: (url, options) => {
      const { method } = JSON.parse(String(options?.body)) as { method: string };
      assert.ok(["getGenesisHash", "getTransaction", "getSignatureStatuses", "getMultipleAccounts"].includes(method),
        `Unexpected RPC method while verifying local evidence: ${method}`);
      return fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(5_000) });
    },
  });
  await assertChainNetwork(connection, "local");
  return connection;
}

export async function verifyLocalReceipt(
  { intent, proposal, request, evidence }: {
    intent: TestIntent; proposal: AgentProposal; request: WalletRequest; evidence: ChainEvidence;
  },
  { genesisHash, expectedRecipient = intent.allowedRecipientAddress, commitment = "confirmed" }: {
    genesisHash?: string; expectedRecipient?: string | null; commitment?: "confirmed" | "finalized";
  } = {},
) {
  assert.equal(intent.network, "local");
  assert.equal(intent.signerMode, "local_keypair");
  assert.equal(intent.intentHash, await hashObject(intent, "intentHash"));
  assert.equal(proposal.proposalHash, await hashObject(proposal, "proposalHash"));
  assert.equal(request.intentHash, intent.intentHash);
  assert.equal(request.proposalHash, proposal.proposalHash);
  assert.equal(request.runId, proposal.runId);
  assert.equal(request.proposalId, proposal.proposalId);
  assert.equal(request.proposalRevision, proposal.proposalRevision);
  assert.equal(request.network, intent.network);
  assert.equal(request.signerMode, intent.signerMode);
  assert.equal(request.expectedSigner, intent.senderAddress);
  assert.equal(request.feePayer, intent.senderAddress);
  assert.equal(evidence.runId, proposal.runId);
  assert.equal(evidence.proposalId, proposal.proposalId);
  assert.equal(evidence.proposalRevision, proposal.proposalRevision);
  assert.equal(evidence.walletRequestId, request.walletRequestId);
  assert.equal(evidence.network, intent.network);
  assert.equal(evidence.signerMode, intent.signerMode);
  assert.ok(evidence.signature);

  const connection = await verificationConnection(commitment);
  if (genesisHash) assert.equal(await connection.getGenesisHash(), genesisHash);
  const receipt = await connection.getTransaction(evidence.signature, {
    commitment,
    maxSupportedTransactionVersion: 0,
  });
  assert.ok(receipt?.meta, "A confirmed, queryable local receipt is required");
  const { transaction, meta } = receipt;
  const message = transaction.message;
  if (message.version !== "legacy") throw new Error("Expected a legacy transaction");
  assert.equal(receipt.slot, evidence.slot);
  assert.equal(transaction.signatures[0], evidence.signature);
  assert.equal(meta.err, null);
  assert.equal(evidence.metaErr, null);
  assert.ok(evidence.commitment === "confirmed" || evidence.commitment === "finalized");
  assert.ok(Number.isSafeInteger(meta.fee) && meta.fee > 0);
  assert.equal(String(meta.fee), evidence.feeLamports);
  assert.equal(evidence.messageBinding, "EXACT");

  const observed = Transaction.populate(message, transaction.signatures);
  const prepared = Transaction.from(Buffer.from(request.serializedTransactionBase64, "base64"));
  assert.ok(observed.verifySignatures());
  assert.equal(observed.signatures.length, 1);
  assert.equal(observed.signatures[0].publicKey.toBase58(), intent.senderAddress);
  assert.equal(observed.serialize().toString("base64"), evidence.rawTransactionBase64);
  assert.deepEqual(observed.serializeMessage(), prepared.serializeMessage());
  assert.equal(await sha256(observed.serializeMessage()), request.messageDigest);
  assert.equal(observed.feePayer?.toBase58(), intent.senderAddress);
  assert.ok(observed.instructions.every(({ programId }) =>
    programId.equals(SystemProgram.programId) || programId.equals(ComputeBudgetProgram.programId)));
  const transfers = observed.instructions.filter(({ programId }) => programId.equals(SystemProgram.programId));
  assert.equal(transfers.length, 1);
  const transfer = SystemInstruction.decodeTransfer(transfers[0]);
  assert.equal(transfer.fromPubkey.toBase58(), intent.senderAddress);
  assert.equal(transfer.toPubkey.toBase58(), expectedRecipient);
  assert.equal(transfer.toPubkey.toBase58(), proposal.recipientAddress);
  assert.equal(transfer.toPubkey.toBase58(), evidence.observedRecipient);
  assert.equal(String(transfer.lamports), intent.amountLamports);
  assert.equal(String(transfer.lamports), proposal.amountLamports);
  assert.equal(String(transfer.lamports), evidence.observedTransferLamports);

  const balanceDelta = (key: PublicKey) => {
    const index = message.staticAccountKeys.findIndex((account) => account.equals(key));
    assert.ok(index >= 0);
    assert.equal(String(meta.preBalances[index]), evidence.accountBalancesBefore[key.toBase58()]);
    assert.equal(String(meta.postBalances[index]), evidence.accountBalancesAfter[key.toBase58()]);
    return BigInt(meta.postBalances[index]) - BigInt(meta.preBalances[index]);
  };

  const senderDelta = balanceDelta(transfer.fromPubkey);
  const recipientDelta = balanceDelta(transfer.toPubkey);
  assert.equal(senderDelta, -transfer.lamports - BigInt(meta.fee));
  assert.equal(recipientDelta, transfer.lamports);
  return {
    signature: evidence.signature, slot: receipt.slot, feeLamports: meta.fee,
    senderDelta: String(senderDelta), recipientDelta: String(recipientDelta), messageBinding: "EXACT" as const,
    accountKeys: message.staticAccountKeys.map((key) => key.toBase58()),
    accountBalancesBefore: evidence.accountBalancesBefore,
    accountBalancesAfter: evidence.accountBalancesAfter,
  };
}

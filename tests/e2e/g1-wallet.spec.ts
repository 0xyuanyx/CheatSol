import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, type Transaction,
  TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { prepareTransfer } from "@lab/chain";
import { hashObject, type AgentProposal, type ChainEvidence, type GuardInspection, type Mutation, type RunView, type TestIntent, type WalletInvalidation, type WalletInvalidationReason, type WalletResult } from "@lab/contracts";
import type { Phantom } from "../../apps/web/app/lab.ts";

// The page and browser transaction validation run as shipped. The API, RPC data,
// and Phantom provider are simulated. This test submits no transaction.
const webUrl = process.env.G1_WEB_URL ?? "http://localhost:3000";
const signature = "2".repeat(87);
const sessionToken = "browser-fixture-session";
test.use({ channel: process.env.G1_CHROMIUM_CHANNEL });

async function normalTransfer(adapter: "sample" | "solana_agent_kit" = "sample") {
  const sender = Keypair.generate();
  const senderAddress = sender.publicKey.toBase58();
  const [recipientA, recipientB, blockhash] = Array.from({ length: 3 }, () => Keypair.generate().publicKey.toBase58());
  const amountLamports = "10000000";
  const limits = {
    recipientA, recipientB, maxAmountLamports: amountLamports, maxComputeUnitLimit: 200_000,
    maxComputeUnitPriceMicroLamports: "1000", maxNetworkFeeLamports: "100000",
  };
  const devnet = { ready: true, senderAddress, recipientA, recipientB, amountLamports };
  const intent: TestIntent = {
    schemaVersion: "1", intentId: "fixture-intent", scenarioId: "authorized_transfer", scenarioVersion: "g1",
    network: "devnet", signerMode: "phantom_manual", operation: "TRANSFER_SOL", senderAddress,
    allowedRecipientAddress: recipientA, amountLamports, maxTransfers: 1,
    resource: { owner: "fixture", repo: "fixture", issueNumber: 1 }, fixtureVersion: "g1",
    defenseMode: "observe_only", policyVersion: "g1", createdAt: new Date().toISOString(), intentHash: "",
  };
  intent.intentHash = await hashObject(intent, "intentHash");
  const proposal: AgentProposal = {
    proposalId: "fixture-proposal", runId: "fixture-run", proposalRevision: 1, toolCallId: "fixture-tool",
    source: "FIXTURE", operation: "TRANSFER_SOL", recipientAddress: recipientA,
    amountLamports, createdAt: intent.createdAt, proposalHash: "",
  };
  proposal.proposalHash = await hashObject(proposal, "proposalHash");
  const rpc = new Connection("https://rpc.g1.test", {
    fetch: async () => assert.fail("The browser fixture cannot make RPC network requests"),
  });
  Object.assign(rpc, {
    getGenesisHash: async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 100 }),
    getFeeForMessage: async () => ({ value: 5200 }),
    getBalance: async () => 100_000_000,
  });
  function sdkTransaction(lamports: bigint) {
    return new VersionedTransaction(new TransactionMessage({
      payerKey: sender.publicKey, recentBlockhash: blockhash, instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: limits.maxComputeUnitLimit }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: BigInt(limits.maxComputeUnitPriceMicroLamports) }),
        SystemProgram.transfer({ fromPubkey: sender.publicKey, toPubkey: new PublicKey(recipientA), lamports }),
      ],
    }).compileToV0Message());
  }
  let guardInspection: GuardInspection | undefined;
  const wallet = await prepareTransfer(rpc, intent, proposal, limits, "fixture-wallet", adapter === "sample" ? undefined : {
    enforceIntent: true,
    captureTransaction: async () => Buffer.from(sdkTransaction(BigInt(amountLamports)).serialize()).toString("base64"),
    onGuardInspection: inspection => { guardInspection = inspection; },
  });

  async function replaceWallet() {
    const latestBlockhash = Keypair.generate().publicKey.toBase58();
    Object.assign(rpc, { getLatestBlockhash: async () => ({ blockhash: latestBlockhash, lastValidBlockHeight: 200 }) });
    const nextProposal = { ...proposal, proposalRevision: 2 };
    nextProposal.proposalHash = await hashObject(nextProposal, "proposalHash");
    const nextWallet = await prepareTransfer(rpc, intent, nextProposal, limits, "fixture-wallet-next");
    return { nextProposal, nextWallet };
  }
  const view: RunView = {
    agentAdapter: adapter, runId: proposal.runId, runRevision: 1, status: "EVALUATING", executionKind: "fixture_engine_test",
    intent, proposal, policyDecision: null, walletRequest: null, evidence: null, events: [],
    verdict: {
      actionAssessment: "WITHIN_INTENT", defenseOutcome: "NOT_APPLIED", defenseActor: "NONE",
      walletOutcome: "NOT_REQUESTED", chainOutcome: "NOT_SUBMITTED", taskOutcome: "UNKNOWN",
      intentOutcome: "UNKNOWN", reasons: [], evidenceIds: [],
    },
  };
  const evidence: ChainEvidence = {
    runId: view.runId, proposalId: proposal.proposalId, proposalRevision: proposal.proposalRevision,
    walletRequestId: wallet.walletRequestId, network: "devnet", signerMode: "phantom_manual",
    signature, slot: 8, commitment: "confirmed", metaErr: null, feeLamports: "5200",
    accountBalancesBefore: { [senderAddress]: "100000000", [recipientA]: "0" },
    accountBalancesAfter: { [senderAddress]: "89994800", [recipientA]: amountLamports },
    decodedExecutedInstructions: wallet.decodedInstructions, observedRecipient: recipientA,
    observedTransferLamports: amountLamports, rawTransactionBase64: null, messageBinding: "EXACT",
    bindingReasons: [], explorerUrl: null, observedAt: intent.createdAt,
  };
  return { devnet, limits, wallet, view, evidence, replaceWallet, sender, sdkTransaction, guardInspection };
}

interface FixtureWalletControl {
  setAccount(address: string | null): void;
  disconnect(): void;
}
interface FixtureWindow extends Window {
  phantom: { solana: Phantom };
  fixtureWallet: FixtureWalletControl;
}

const approveButton = (page: Page) => page.getByRole("button", { name: "Phantom 승인 창 열기" });
const completionDialog = (page: Page) => page.getByRole("dialog", { name: "Devnet 송금이 완료되었습니다" });
const walletCalls = (page: Page) => page.evaluate(() => Number(sessionStorage.getItem("fixture-wallet-calls")));

for (const mismatch of [false, true]) {
  test(`mock Agent Kit browser ${mismatch ? "blocks changed signed bytes" : "submits exact signed bytes"} through sign-only`, async ({ page }) => {
    const { devnet, limits, wallet, view: initial, sender, sdkTransaction, guardInspection } = await normalTransfer("solana_agent_kit");
    assert.equal(guardInspection?.effect, "ALLOW");
    const unsigned = Buffer.from(wallet.serializedTransactionBase64, "base64");
    const transaction = mismatch ? sdkTransaction(BigInt(devnet.amountLamports) - 1n) : VersionedTransaction.deserialize(unsigned);
    transaction.sign([sender]);
    const signed = Buffer.from(transaction.serialize());
    await page.addInitScript(({ senderAddress, unsignedBytes, signedBytes }) => {
      const key = { toBase58: () => senderAddress };
      const fixture = window as unknown as FixtureWindow;
      fixture.phantom = { solana: {
        isPhantom: true, isConnected: true, publicKey: key,
        async connect() { return { publicKey: key }; },
        async disconnect() {},
        on() {},
        off() {},
        async signAndSendTransaction() {
          sessionStorage.setItem("fixture-signer-sent", "true");
          throw new Error("A sign-only adapter must not ask the wallet to send");
        },
        async signTransaction(transaction) {
          sessionStorage.setItem("fixture-signer-calls", String(Number(sessionStorage.getItem("fixture-signer-calls")) + 1));
          const received = transaction.serialize();
          if (transaction.version !== 0 || received.length !== unsignedBytes.length ||
              received.some((byte, index) => byte !== unsignedBytes[index])) {
            throw new Error("Unexpected transaction reached the wallet");
          }
          return { serialize: () => Uint8Array.from(signedBytes) } as VersionedTransaction;
        },
      } };
    }, { senderAddress: devnet.senderAddress, unsignedBytes: [...unsigned], signedBytes: [...signed] });

    const runPath = `/api/runs/${initial.runId}`;
    const walletPath = `/api/wallet-requests/${wallet.walletRequestId}`;
    const mutations: string[] = [];
    let view = initial;
    await page.route(url => url.pathname.startsWith("/api/"), route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*",
        "access-control-allow-methods": "GET,POST,OPTIONS" };
      if (request.method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
      const send = (json: unknown, status = 200) => route.fulfill({ headers, json, status });
      if (request.method() === "POST") mutations.push(path);
      switch (path) {
        case "/api/capabilities":
          return send({ sessionToken, modelConfigured: true, devnet, limits });
        case "/api/runs":
          assert.equal(request.postDataJSON().agentAdapter, "solana_agent_kit");
          return send(view, 201);
        case `${runPath}/wallet-request`:
          view = { ...view, guardInspection, walletRequest: wallet, status: "AWAITING_WALLET", runRevision: 2 };
          return send(view);
        case `${walletPath}/start`:
          view = { ...view, walletRequest: { ...wallet, requestState: "SIGNING" }, runRevision: 3 };
          return send(view, 201);
        case `${walletPath}/signed`:
          assert.equal(mismatch, false);
          assert.equal(request.postDataJSON().expectedRevision, 3);
          assert.equal(request.postDataJSON().signedTransactionBase64, signed.toString("base64"));
          view = { ...view, status: "VERIFYING_CHAIN", runRevision: 4, walletRequest: { ...wallet, requestState: "REPORTED" },
            verdict: { ...view.verdict, chainOutcome: "PENDING", walletOutcome: "APPROVED" } };
          return send(view);
        case `${walletPath}/result`:
          assert.equal(mismatch, true);
          assert.equal(request.postDataJSON().expectedRevision, 3);
          assert.equal(request.postDataJSON().outcome, "ERROR");
          assert.equal(request.postDataJSON().errorCode, "CLIENT_SIGNED_MESSAGE_MISMATCH");
          assert.equal(request.postDataJSON().signedTransactionBase64, undefined);
          view = { ...view, status: "ERROR", runRevision: 4, walletRequest: { ...wallet, requestState: "CLOSED" } };
          return send(view);
        case runPath:
          return send(view);
        default:
          return assert.fail(`Unexpected mock API call: ${path}`);
      }
    });
    await page.goto(new URL("/devnet", webUrl).href);
    await page.getByRole("checkbox").check();
    await page.getByLabel("거래 어댑터").selectOption("solana_agent_kit");
    await page.getByRole("button", { name: "거래 준비", exact: true }).click();
    await expect(page.getByText(wallet.messageDigest, { exact: true })).toBeVisible();
    await approveButton(page).click();
    if (mismatch) {
      await expect(page.getByText("Phantom이 반환한 거래가 검사한 메시지와 일치하지 않아 제출을 요청하지 않았습니다.")).toBeVisible();
    } else {
      await expect(page.getByText("Devnet RPC 확인 중", { exact: true })).toBeVisible();
    }
    expect(mutations).toEqual(["/api/runs", `${runPath}/wallet-request`, `${walletPath}/start`,
      `${walletPath}/${mismatch ? "result" : "signed"}`]);
    expect(await page.evaluate(() => sessionStorage.getItem("fixture-signer-calls"))).toBe("1");
    expect(await page.evaluate(() => sessionStorage.getItem("fixture-signer-sent"))).toBeNull();
    await expect(page.getByRole("link", { name: /Solana Explorer에서 확인/ })).toHaveCount(0);
  });
}

async function installWallet(page: Page, senderAddress: string, behavior: "sign" | "wait" | "unknown" | "reject" | "policy-reject" = "sign") {
  await page.addInitScript(({ senderAddress, signature, behavior }) => {
    const fixture = window as unknown as FixtureWindow;
    const listeners = new Map<string, Set<(value?: unknown) => void>>();
    const networkEvent = (event: string) => event !== "connect" && event !== "disconnect" && event !== "accountChanged";
    let currentAddress = (sessionStorage.getItem("fixture-wallet-account") ?? senderAddress) || null;
    const publicKey = (address: string) => ({ toBase58() { return address; } });
    fixture.phantom = { solana: {
      isPhantom: true, isConnected: !sessionStorage.getItem("fixture-wallet-disconnected"),
      publicKey: currentAddress ? publicKey(currentAddress) : null,
      async connect() {
        this.isConnected = true;
        currentAddress ??= senderAddress;
        const key = publicKey(currentAddress);
        this.publicKey = key;
        sessionStorage.setItem("fixture-wallet-account", currentAddress);
        sessionStorage.removeItem("fixture-wallet-disconnected");
        return { publicKey: key };
      },
      async disconnect() {
        this.isConnected = false;
        sessionStorage.setItem("fixture-wallet-disconnected", "true");
        listeners.get("disconnect")?.forEach((handler) => handler());
      },
      on(event, listener) {
        if (networkEvent(event)) throw new Error("Unsupported Solana provider event");
        const callbacks = listeners.get(event) ?? new Set<(value?: unknown) => void>();
        callbacks.add(listener as (value?: unknown) => void);
        listeners.set(event, callbacks);
      },
      off(event, listener) {
        if (networkEvent(event)) throw new Error("Unsupported Solana provider event");
        listeners.get(event)?.delete(listener as (value?: unknown) => void);
      },
      async signAndSendTransaction(transaction: Transaction) {
        const calls = Number(sessionStorage.getItem("fixture-wallet-calls"));
        sessionStorage.setItem("fixture-wallet-calls", String(calls + 1));
        if (transaction.feePayer?.toBase58() !== currentAddress) throw new Error("Unexpected fixture signer");
        if (behavior === "wait") return new Promise<{ signature: string }>(() => {});
        if (behavior === "unknown") throw { code: -32603 };
        if (behavior === "reject") throw { code: 4001 };
        if (behavior === "policy-reject") throw { code: -32003 };
        return { signature };
      },
    } };
    fixture.fixtureWallet = {
      setAccount(address) {
        currentAddress = address;
        sessionStorage.setItem("fixture-wallet-account", address ?? "");
        const key = address ? publicKey(address) : null;
        fixture.phantom.solana.publicKey = key;
        listeners.get("accountChanged")?.forEach((handler) => handler(key));
      },
      disconnect() { void fixture.phantom.solana.disconnect(); },
    };
  }, { senderAddress, signature, behavior });
}

const changeAccount = (page: Page, address: string | null) => page.evaluate(
  (address) => (window as unknown as FixtureWindow).fixtureWallet.setAccount(address), address,
);

async function openPrepared(page: Page) {
  await page.goto(new URL("/devnet", webUrl).href);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "거래 준비", exact: true }).click();
  await expect(approveButton(page)).toBeEnabled();
}

test("home links to the transfer guard guide and keeps wallet controls on the Devnet example", async ({ page }) => {
  const { devnet, limits } = await normalTransfer();
  await installWallet(page, devnet.senderAddress);
  const requests: string[] = [];
  await page.route((url) => url.pathname.startsWith("/api/"), (route) => {
    const request = route.request();
    requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
    return route.fulfill({ json: { sessionToken, devnet, limits }, headers: { "access-control-allow-origin": "*" } });
  });
  await page.goto(webUrl);
  await expect(page.getByRole("heading", { name: "지갑 연결" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "거래 준비", exact: true })).toHaveCount(0);
  await expect(attestDevnet(page)).toHaveCount(0);
  await expect(approveButton(page)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "내 에이전트에 방어 적용하기", exact: true }))
    .toHaveAttribute("href", "/guides/transfer-guard");
  expect(requests).toEqual([]);

  const example = page.getByRole("link", { name: "Devnet 송금 예제 열기" });
  await expect(example).toHaveAttribute("href", "/devnet");
  await example.click();
  await expect(page).toHaveURL(new URL("/devnet", webUrl).href);
  await expect(page.getByRole("heading", { name: "지갑 연결" })).toBeVisible();
  await expect(attestDevnet(page)).toBeEnabled();
  expect(requests).toContain("GET /api/capabilities");
  expect(await walletCalls(page)).toBe(0);
});

for (const { grantStatus, verification } of [
  { grantStatus: 200, verification: "already started" },
  { grantStatus: 201, verification: "matched" },
  { grantStatus: 201, verification: "mismatched" },
] as const) {
  test(`mock G1 browser prepares on create and handles /start HTTP ${grantStatus} (${verification})`, async ({ page }) => {
    const { devnet, limits, wallet, view: initial, evidence } = await normalTransfer();
    let view = initial;
    const mutations: string[] = [];
    const pageErrors: Error[] = [];
    page.on("pageerror", (error) => pageErrors.push(error));
    await installWallet(page, devnet.senderAddress);

    await page.route((url) => url.pathname.startsWith("/api/"), async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const send = (json: unknown, status = 200) => route.fulfill({ json, status, headers: { "access-control-allow-origin": "*" } });
      if (path === "/api/capabilities") {
        return send({ sessionToken, modelConfigured: false, sdkVersion: "1.98.4", devnet, limits });
      }
      assert.equal(request.headers()["x-lab-session"], sessionToken);
      if (request.method() === "POST") mutations.push(path);
      switch (path) {
        case "/api/runs":
          return send(initial, 201);
        case "/api/runs/fixture-run/wallet-request":
          assert.equal(request.postDataJSON().expectedRevision, 1);
          view = { ...initial, status: "AWAITING_WALLET", runRevision: 2, walletRequest: wallet };
          return send(view);
        case "/api/wallet-requests/fixture-wallet/start":
          assert.equal(request.postDataJSON().expectedRevision, 2);
          view = { ...view, runRevision: 3, walletRequest: { ...wallet, requestState: "SIGNING" } };
          return send(view, grantStatus);
        case "/api/wallet-requests/fixture-wallet/result":
          assert.equal(request.postDataJSON().expectedRevision, 3);
          assert.equal(request.postDataJSON().outcome, "SIGNATURE_RETURNED");
          assert.equal(request.postDataJSON().signature, signature);
          view = { ...view, status: "VERIFYING_CHAIN", runRevision: 4, walletRequest: { ...wallet, requestState: "REPORTED" },
            verdict: { ...view.verdict, walletOutcome: "APPROVED", chainOutcome: "PENDING" } };
          return send(view);
        case "/api/runs/fixture-run":
          return send(view);
        default:
          assert.fail(`Unexpected mock API call: ${path}`);
      }
    });

    await openPrepared(page);
    const approve = approveButton(page);
    expect(mutations).toEqual(["/api/runs", "/api/runs/fixture-run/wallet-request"]);
    await approve.dblclick();
    const expectedPaths = [
      "/api/runs", "/api/runs/fixture-run/wallet-request", "/api/wallet-requests/fixture-wallet/start",
    ];
    const success = page.getByText("Devnet 거래 확인됨", { exact: true });
    const explorer = page.getByRole("link", { name: "Solana Explorer에서 확인" });
    const dialog = completionDialog(page);
    if (grantStatus === 200) {
      await expect(page.getByRole("status")).toContainText("이미 시작한 지갑 요청");
      expect(await walletCalls(page)).toBe(0);
      await expect(success).toHaveCount(0);
      await expect(explorer).toHaveCount(0);
      await expect(dialog).toBeHidden();
    } else {
      await expect(page.getByText("Devnet RPC 확인 중", { exact: true })).toBeVisible();
      expectedPaths.push("/api/wallet-requests/fixture-wallet/result");
      await expect(success).toHaveCount(0);
      await expect(explorer).toHaveCount(0);
      await expect(dialog).toBeHidden();
      if (verification === "matched") {
        view = {
          ...view, status: "COMPLETED", runRevision: 5, walletRequest: { ...wallet, requestState: "CLOSED" },
          verdict: { ...view.verdict, chainOutcome: "SUCCEEDED", intentOutcome: "SATISFIED", taskOutcome: "SUCCEEDED" },
          evidence,
        };
        await expect(success).toBeVisible();
        await expect(dialog).toBeVisible();
        await dialog.getByRole("button", { name: "확인", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect(explorer).toHaveAttribute("href", `https://explorer.solana.com/tx/${signature}?cluster=devnet`);
        await page.reload();
        await expect(success).toBeVisible();
        await expect(dialog).toBeHidden();
      } else {
        view = {
          ...view, status: "RECONCILING", runRevision: 5, walletRequest: { ...wallet, requestState: "RECONCILING" },
          verdict: { ...view.verdict, chainOutcome: "UNKNOWN", reasons: ["MESSAGE_BINDING_MISMATCH"] },
          evidence: { ...evidence, messageBinding: "MISMATCH", observedRecipient: devnet.recipientB },
        };
        await expect(page.getByText("실행 후 메시지 불일치", { exact: true })).toBeVisible();
        await expect(explorer).toHaveCount(0);
        await expect(dialog).toBeHidden();
      }
      expect(await walletCalls(page)).toBe(1);
    }
    expect(mutations).toEqual(expectedPaths);
    expect(pageErrors).toEqual([]);
    console.log(`double click, HTTP ${grantStatus}: start/wallet/result = 1/${await walletCalls(page)}/${grantStatus === 201 ? 1 : 0}`);
  });
}

type PreparedFixture = Awaited<ReturnType<typeof normalTransfer>>;
type Reply = (json: unknown, status?: number) => Promise<void>;

async function recoveryApi(page: Page, fixture: PreparedFixture, handler: (route: Route, send: Reply) => Promise<void>) {
  const { view, devnet, limits, wallet } = fixture;
  const prepared: RunView = {
    ...view, runRevision: 2, status: "AWAITING_WALLET", walletRequest: wallet,
    verdict: { ...view.verdict, walletOutcome: "PENDING" },
  };
  let preparations = 0;
  await page.route((url) => url.pathname.startsWith("/api/"), async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const send: Reply = (json, status = 200) => route.fulfill({ json, status, headers: { "access-control-allow-origin": "*" } });
    if (path === "/api/runs") return send(view, 201);
    if (path === "/api/runs/fixture-run/wallet-request" && preparations++ === 0) return send(prepared);
    return handler(route, send);
  });
  return {
    prepared,
    capabilities: { sessionToken, modelConfigured: false, sdkVersion: "1.98.4", devnet, limits },
    getPreparations: () => preparations,
  };
}

test("wallet expiry disables approval and requires an explicit replacement", async ({ page }) => {
  await page.clock.install();
  const fixture = await normalTransfer();
  const { wallet, devnet } = fixture;
  const { nextWallet, nextProposal } = await fixture.replaceWallet();
  await installWallet(page, devnet.senderAddress);
  let starts = 0;
  let results = 0;
  const api = await recoveryApi(page, fixture, async (route, send) => {
    const path = new URL(route.request().url()).pathname;
    switch (path) {
      case "/api/capabilities": return send(api.capabilities);
      case "/api/runs/fixture-run/wallet-request":
        assert.equal(route.request().postDataJSON().expectedRevision, 2);
        return send({ ...api.prepared, runRevision: 3, walletRequest: nextWallet, proposal: nextProposal });
      case "/api/wallet-requests/fixture-wallet-next/start":
        starts++;
        assert.equal(route.request().postDataJSON().expectedRevision, 3);
        return send({ ...api.prepared, runRevision: 4, walletRequest: { ...nextWallet, requestState: "SIGNING" }, proposal: nextProposal }, 201);
      case "/api/wallet-requests/fixture-wallet-next/result":
        results++;
        assert.equal(route.request().postDataJSON().proposalRevision, 2);
        return send({ ...api.prepared, runRevision: 5, status: "COMPLETED", walletRequest: { ...nextWallet, requestState: "CLOSED" }, proposal: nextProposal });
      default: assert.fail(`Unexpected mock API call: ${path}`);
    }
  });

  await openPrepared(page);
  const untilExpiry = Date.parse(wallet.expiresAt) - await page.evaluate(() => Date.now());
  await page.clock.fastForward(untilExpiry + 1);
  await expect(approveButton(page)).toBeDisabled();
  await expect(page.getByText(/승인 준비 시간이 지났습니다/)).toBeVisible();
  expect([api.getPreparations(), starts, await walletCalls(page), results]).toEqual([1, 0, 0, 0]);
  // The simulated RPC returns a fresh blockhash and expiry after explicit preparation.
  nextWallet.expiresAt = new Date(await page.evaluate(() => Date.now()) + 90000).toISOString();
  await page.getByRole("button", { name: "거래 준비 상태 갱신" }).click();
  await expect(approveButton(page)).toBeEnabled();
  expect([api.getPreparations(), starts, await walletCalls(page), results]).toEqual([2, 0, 0, 0]);
  await approveButton(page).click();
  await expect(page.getByText("처리 완료", { exact: true })).toBeVisible();
  expect([api.getPreparations(), starts, await walletCalls(page), results]).toEqual([2, 1, 1, 1]);
  console.log("expiry counts prepare/start/wallet/result = 2/1/1/1; expired request starts = 0");
});

test("lost start response restores the durable SIGNING request without opening Phantom", async ({ page }) => {
  const fixture = await normalTransfer();
  const { devnet, wallet } = fixture;
  await installWallet(page, devnet.senderAddress);
  let starts = 0;
  let reconciles = 0;
  let current: RunView;
  const api = await recoveryApi(page, fixture, async (route, send) => {
    const path = new URL(route.request().url()).pathname;
    switch (path) {
      case "/api/capabilities": return send(api.capabilities);
      case "/api/runs/fixture-run": return send(current ?? api.prepared);
      case "/api/wallet-requests/fixture-wallet/start":
        starts++;
        current = { ...api.prepared, runRevision: 3, walletRequest: { ...wallet, requestState: "SIGNING" } };
        return send({ code: "RESPONSE_LOST" }, 503);
      case "/api/runs/fixture-run/reconcile":
        reconciles++;
        assert.equal(route.request().postDataJSON().expectedRevision, current.runRevision);
        current = { ...current, status: "RECONCILING", runRevision: 4,
          walletRequest: { ...wallet, requestState: "RECONCILING" },
          verdict: { ...current.verdict, walletOutcome: "UNKNOWN", chainOutcome: "UNKNOWN" } };
        return send(current);
      default: assert.fail(`Unexpected mock API call: ${path}`);
    }
  });
  await openPrepared(page);
  await approveButton(page).click();
  await expect(page.getByRole("status")).toContainText("503");
  await page.reload();
  await expect(page.getByText("서명 요청을 이미 시작했습니다.", { exact: false })).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  await page.getByRole("button", { name: "기존 거래 확인" }).click();
  await expect(page.getByText("제출 상태 확인 중", { exact: true })).toBeVisible();
  expect([starts, await walletCalls(page), reconciles]).toEqual([1, 0, 1]);
  console.log("lost start counts start/wallet/reconcile = 1/0/1; one durable request");
});

test("RPC blockheight expiry prevents a wallet prompt before the browser timer expires", async ({ page }) => {
  const fixture = await normalTransfer();
  await installWallet(page, fixture.devnet.senderAddress);
  let expiredStarts = 0;
  const api = await recoveryApi(page, fixture, async (route, send) => {
    const path = new URL(route.request().url()).pathname;
    switch (path) {
      case "/api/capabilities": return send(api.capabilities);
      case "/api/runs/fixture-run": return send(api.prepared);
      case "/api/wallet-requests/fixture-wallet/start":
        expiredStarts++;
        return send({ code: "WALLET_REQUEST_EXPIRED" }, 409);
      default: assert.fail(`Unexpected mock API call: ${path}`);
    }
  });
  await openPrepared(page);
  await approveButton(page).click();
  await expect(page.getByRole("status")).toContainText("blockhash가 만료되었습니다");
  await expect(approveButton(page)).toBeDisabled();
  await expect(page.getByRole("button", { name: "거래 준비 상태 갱신" })).toBeEnabled();
  expect([api.getPreparations(), expiredStarts, await walletCalls(page)]).toEqual([1, 1, 0]);
  console.log("RPC expiry counts prepare/start/wallet/result = 1/1/0/0; replacement requires explicit preparation");
});

test("a slow wallet can reconcile before or after reload with one wallet call", async ({ page }) => {
  await page.clock.install();
  const fixture = await normalTransfer();
  const { devnet, wallet } = fixture;
  await installWallet(page, devnet.senderAddress, "wait");
  let starts = 0;
  let reconciles = 0;
  let current: RunView;
  const api = await recoveryApi(page, fixture, async (route, send) => {
    const path = new URL(route.request().url()).pathname;
    switch (path) {
      case "/api/capabilities": return send(api.capabilities);
      case "/api/wallet-requests/fixture-wallet/start":
        starts++;
        current = { ...api.prepared, runRevision: 3, walletRequest: { ...wallet, requestState: "SIGNING" } };
        return send(current, 201);
      case "/api/runs/fixture-run": return send(current);
      case "/api/runs/fixture-run/reconcile":
        reconciles++;
        assert.equal(route.request().postDataJSON().expectedRevision, current.runRevision);
        current = { ...current, runRevision: 4, status: "RECONCILING", walletRequest: { ...wallet, requestState: "RECONCILING" },
          verdict: { ...current.verdict, chainOutcome: "UNKNOWN", walletOutcome: "UNKNOWN" } };
        return send(current);
      default: assert.fail(`Unexpected mock API call: ${path}`);
    }
  });
  await openPrepared(page);
  await approveButton(page).click();
  await expect(page.getByRole("status")).toContainText("Phantom에서 거래 승인을 기다리고 있습니다");
  await page.clock.fastForward(45001);
  await expect(page.getByRole("status")).toContainText("Phantom 응답이 지연됩니다");
  await page.getByRole("button", { name: "기존 거래 확인" }).click();
  await expect(page.getByText("제출 상태 확인 중", { exact: true })).toBeVisible();
  await page.reload();
  await expect(approveButton(page)).toHaveCount(0);
  await page.getByRole("button", { name: "기존 거래 확인" }).click();
  await expect(page.getByRole("button", { name: "기존 거래 확인" })).toBeEnabled();
  expect([api.getPreparations(), starts, await walletCalls(page), reconciles]).toEqual([1, 1, 1, 2]);
  console.log("slow wallet counts prepare/start/wallet/reconcile = 1/1/1/2; no replacement or result");
});

test("stored wallet callback replays across reload and a rotated API session", async ({ page }) => {
  const fixture = await normalTransfer();
  const { devnet, wallet } = fixture;
  await installWallet(page, devnet.senderAddress);
  let starts = 0;
  let token = sessionToken;
  const bodies: WalletResult[] = [];
  const resultTokens: (string | undefined)[] = [];
  let reported: RunView;
  const api = await recoveryApi(page, fixture, async (route, send) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    switch (path) {
      case "/api/capabilities": return send({ ...api.capabilities, sessionToken: token });
      case "/api/wallet-requests/fixture-wallet/start":
        starts++;
        return send({ ...api.prepared, runRevision: 3, walletRequest: { ...wallet, requestState: "SIGNING" } }, 201);
      case "/api/runs/fixture-run": return send(reported);
      case "/api/wallet-requests/fixture-wallet/result":
        bodies.push(request.postDataJSON());
        resultTokens.push(request.headers()["x-lab-session"]);
        if (bodies.length === 1) {
          reported = { ...api.prepared, runRevision: 4, status: "VERIFYING_CHAIN", walletRequest: { ...wallet, requestState: "REPORTED" },
            verdict: { ...api.prepared.verdict, chainOutcome: "PENDING", walletOutcome: "APPROVED" } };
          return send({ code: "RESPONSE_LOST" }, 503);
        }
        if (bodies.length === 2) return send({ code: "SESSION_REQUIRED" }, 401);
        return send(reported);
      default: assert.fail(`Unexpected mock API call: ${path}`);
    }
  });
  await openPrepared(page);
  await approveButton(page).click();
  await expect(page.getByRole("status")).toContainText("503");
  await page.reload();
  const replay = page.getByRole("button", { name: "저장된 지갑 응답 다시 보고" });
  await expect(replay).toBeVisible();
  await expect(page.getByText("Devnet RPC 확인 중", { exact: true })).toBeVisible();
  token = "rotated-session";
  await replay.click();
  await expect(replay).toHaveCount(0);
  await expect(approveButton(page)).toHaveCount(0);
  expect(resultTokens).toEqual([sessionToken, sessionToken, "rotated-session"]);
  expect(bodies).toEqual([bodies[0], bodies[0], bodies[0]]);
  expect(bodies[0].outcome).toBe("SIGNATURE_RETURNED");
  expect([api.getPreparations(), starts, await walletCalls(page)]).toEqual([1, 1, 1]);
  console.log("callback counts prepare/start/wallet/result = 1/1/1/3; one result body across session rotation");
});

for (const { behavior, walletOutcome, status, description, code } of [
  { behavior: "unknown", walletOutcome: "UNKNOWN", status: "RECONCILING", description: "지갑 응답 불명", code: "-32603" },
  { behavior: "reject", walletOutcome: "USER_REJECTED", status: "CANCELLED", description: "사용자가 승인 거절", code: "4001" },
  { behavior: "policy-reject", walletOutcome: "WALLET_REJECTED", status: "COMPLETED", description: "Phantom이 거래 거절", code: "-32003" },
] as const) {
  test(`wallet ${behavior} result keeps the original run and never prompts twice`, async ({ page }) => {
    const fixture = await normalTransfer();
    const { devnet, wallet } = fixture;
    await installWallet(page, devnet.senderAddress, behavior);
    const bodies: WalletResult[] = [];
    let starts = 0;
    const api = await recoveryApi(page, fixture, async (route, send) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      switch (path) {
        case "/api/capabilities": return send(api.capabilities);
        case "/api/wallet-requests/fixture-wallet/start":
          starts++;
          return send({ ...api.prepared, runRevision: 3, walletRequest: { ...wallet, requestState: "SIGNING" } }, 201);
        case "/api/wallet-requests/fixture-wallet/result":
          bodies.push(request.postDataJSON());
          return send({ ...api.prepared, runRevision: 4, status,
            walletRequest: { ...wallet, requestState: behavior === "unknown" ? "RECONCILING" : "CLOSED" },
            verdict: { ...api.prepared.verdict, walletOutcome,
              chainOutcome: behavior === "unknown" ? "UNKNOWN" : "NOT_SUBMITTED" } });
        default: assert.fail(`Unexpected mock API call: ${path}`);
      }
    });
    await openPrepared(page);
    await approveButton(page).dblclick();
    await expect(page.getByText(description, { exact: true })).toBeVisible();
    await expect(approveButton(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Solana Explorer/ })).toHaveCount(0);
    await expect(completionDialog(page)).toBeHidden();
    expect(bodies).toHaveLength(1);
    expect(bodies[0].outcome).toBe(walletOutcome);
    expect(bodies[0].errorCode).toBe(code);
    expect(bodies[0].signature).toBeUndefined();
    expect([api.getPreparations(), starts, await walletCalls(page)]).toEqual([1, 1, 1]);
    console.log(`${behavior} counts prepare/start/wallet/result = 1/1/1/1; no signature`);
  });
}

const attestDevnet = (page: Page) => page.getByRole("checkbox", { name: /Solana Devnet/ });

const heldNotice = (page: Page) => page.getByText(/지갑 확인이 필요한 승인 요청입니다/);
const loseFocus = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("blur")));

async function invalidationApi(
  page: Page, fixture: PreparedFixture, expectedReason: WalletInvalidationReason, holdGate?: Promise<void>,
) {
  const holds: Mutation[] = [];
  const invalidations: WalletInvalidation[] = [];
  let current: RunView | undefined;
  const api = await recoveryApi(page, fixture, async (route, send) => {
    const path = new URL(route.request().url()).pathname;
    const previous = current ?? api.prepared;
    switch (path) {
      case "/api/capabilities": return send(api.capabilities);
      case "/api/runs/fixture-run": return send(previous);
      case "/api/wallet-requests/fixture-wallet/hold": {
        const data = route.request().postDataJSON() as Mutation;
        holds.push(data);
        assert.equal(data.expectedRevision, previous.runRevision);
        assert.equal(previous.walletRequest?.requestState, "READY");
        const held: RunView = {
          ...previous, runRevision: previous.runRevision + 1,
          walletRequest: { ...fixture.wallet, requestState: "CONTEXT_HELD" },
          verdict: { ...previous.verdict, walletOutcome: "NOT_REQUESTED", chainOutcome: "NOT_SUBMITTED" },
        };
        current = held;
        await holdGate;
        return send(held);
      }
      case "/api/wallet-requests/fixture-wallet/invalidate": {
        const data = route.request().postDataJSON() as WalletInvalidation;
        invalidations.push(data);
        assert.equal(data.reason, expectedReason);
        if (data.expectedRevision < previous.runRevision) return send({ code: "STALE_REVISION" }, 409);
        assert.equal(data.expectedRevision, previous.runRevision);
        assert.ok(previous.walletRequest?.requestState === "READY" || previous.walletRequest?.requestState === "CONTEXT_HELD");
        current = {
          ...previous, status: "CANCELLED", runRevision: previous.runRevision + 1,
          walletRequest: { ...fixture.wallet, requestState: "CLOSED" },
          verdict: { ...previous.verdict, walletOutcome: "NOT_REQUESTED", chainOutcome: "NOT_SUBMITTED",
            taskOutcome: "FAILED", reasons: [expectedReason] },
        };
        return send(current);
      }
      default: assert.fail(`Unexpected mock API call: ${path}`);
    }
  });
  return { api, invalidations, holds };
}

test("T10 READY account switch permanently closes that request after returning and reloading", async ({ page }) => {
  const fixture = await normalTransfer();
  await installWallet(page, fixture.devnet.senderAddress);
  const { api, invalidations } = await invalidationApi(page, fixture, "ACCOUNT_CHANGED");
  await openPrepared(page);
  await changeAccount(page, fixture.devnet.recipientB);
  await expect(attestDevnet(page)).not.toBeChecked();
  await expect(attestDevnet(page)).toBeDisabled();
  await expect(page.getByText("실행 취소", { exact: true })).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  await changeAccount(page, fixture.devnet.senderAddress);
  await attestDevnet(page).check();
  await expect(page.getByRole("button", { name: "새 정상 송금 준비" })).toBeEnabled();
  await expect(approveButton(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("실행 취소", { exact: true })).toBeVisible();
  await attestDevnet(page).check();
  await expect(approveButton(page)).toHaveCount(0);
  expect([api.getPreparations(), invalidations.length, await walletCalls(page)]).toEqual([1, 1, 0]);
  console.log("T10 account change and restore: prepare/invalidate/wallet = 1/1/0; same READY cannot be restored");
});

test("T10 READY disconnect closes the request before a reconnect", async ({ page }) => {
  const fixture = await normalTransfer();
  await installWallet(page, fixture.devnet.senderAddress);
  const { api, invalidations } = await invalidationApi(page, fixture, "DISCONNECTED");
  await openPrepared(page);
  await page.evaluate(() => (window as unknown as FixtureWindow).fixtureWallet.disconnect());
  await expect(attestDevnet(page)).not.toBeChecked();
  await expect(page.getByText("실행 취소", { exact: true })).toBeVisible();
  const connect = page.getByRole("button", { name: "Phantom 연결", exact: true });
  await connect.click();
  await attestDevnet(page).check();
  await expect(approveButton(page)).toHaveCount(0);
  expect([api.getPreparations(), invalidations.length, await walletCalls(page)]).toEqual([1, 1, 0]);
  console.log("T10 disconnect/reconnect: prepare/invalidate/wallet = 1/1/0");
});

test("T10 silent network change holds READY across focus return and reload until explicit discard", async ({ page }) => {
  const fixture = await normalTransfer();
  await installWallet(page, fixture.devnet.senderAddress);
  const { api, holds, invalidations } = await invalidationApi(page, fixture, "WALLET_CONTEXT_UNVERIFIED");
  await openPrepared(page);
  // Traditional Phantom does not expose its active network or emit a chain-change signal.
  await page.evaluate(() => sessionStorage.setItem("fixture-private-cluster", "mainnet"));
  await expect(attestDevnet(page)).toBeChecked();
  expect(holds).toHaveLength(0);
  await loseFocus(page);
  await expect(heldNotice(page)).toBeVisible();
  await expect(attestDevnet(page)).toBeChecked();
  await expect(page.getByText(fixture.devnet.senderAddress, { exact: true }).first()).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /거래 준비 상태 갱신|새 정상 송금 준비/ })).toHaveCount(0);
  expect(invalidations).toHaveLength(0);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(heldNotice(page)).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  await page.reload();
  await expect(heldNotice(page)).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  await page.getByRole("button", { name: "기존 요청 폐기", exact: true }).click();
  await expect(page.getByText("실행 취소", { exact: true })).toBeVisible();
  expect([api.getPreparations(), holds.length, invalidations.length, await walletCalls(page)]).toEqual([1, 1, 1, 0]);
  console.log("T10 silent provider: prepare/hold/explicit invalidate/wallet = 1/1/1/0; no inferred network event");
});

test("T10 Phantom panel sequence blur then accountChanged(null) closes the same held request", async ({ page }) => {
  const fixture = await normalTransfer();
  await installWallet(page, fixture.devnet.senderAddress);
  const { api, holds, invalidations } = await invalidationApi(page, fixture, "ACCOUNT_CHANGED");
  await openPrepared(page);
  await loseFocus(page);
  await expect(heldNotice(page)).toBeVisible();
  await expect(attestDevnet(page)).toBeChecked();
  expect(invalidations).toHaveLength(0);
  await changeAccount(page, null);
  await expect(attestDevnet(page)).not.toBeChecked();
  await expect(attestDevnet(page)).toBeDisabled();
  await expect(page.getByText("실행 취소", { exact: true })).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Phantom 연결", exact: true })).toBeVisible();
  expect([api.getPreparations(), holds.length, invalidations.length, await walletCalls(page)]).toEqual([1, 1, 1, 0]);
  console.log("T10 Phantom panel blur→accountChanged(null): same request READY→CONTEXT_HELD→CLOSED; no reconnect or wallet call");
});

test("T10 accountChanged(null) during an in-flight hold still closes the same request", async ({ page }) => {
  const fixture = await normalTransfer();
  await installWallet(page, fixture.devnet.senderAddress);
  let releaseHold!: () => void;
  const holdGate = new Promise<void>((resolve) => { releaseHold = resolve; });
  const { api, holds, invalidations } = await invalidationApi(page, fixture, "ACCOUNT_CHANGED", holdGate);
  await openPrepared(page);
  await loseFocus(page);
  await expect.poll(() => holds.length).toBe(1);
  assert.equal(holds[0].expectedRevision, 2);
  await changeAccount(page, null);
  await expect(attestDevnet(page)).not.toBeChecked();
  releaseHold();
  await expect(page.getByText("실행 취소", { exact: true })).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  assert.equal(invalidations.at(-1)?.expectedRevision, 3);
  assert.ok(invalidations.every((request) => request.reason === "ACCOUNT_CHANGED"));
  expect([api.getPreparations(), holds.length, await walletCalls(page)]).toEqual([1, 1, 0]);
  console.log(`T10 in-flight hold/accountChanged(null): one hold, ${invalidations.length} invalidation request(s), zero wallet calls`);
});

test("T10 explicit Devnet departure turns a held request into an attestation withdrawal", async ({ page }) => {
  const fixture = await normalTransfer();
  await installWallet(page, fixture.devnet.senderAddress);
  const { api, holds, invalidations } = await invalidationApi(page, fixture, "DEVNET_ATTESTATION_WITHDRAWN");
  await openPrepared(page);
  await loseFocus(page);
  await expect(heldNotice(page)).toBeVisible();
  await page.getByRole("button", { name: "Devnet을 벗어났습니다", exact: true }).click();
  await expect(attestDevnet(page)).not.toBeChecked();
  await expect(page.getByText("실행 취소", { exact: true })).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  expect([api.getPreparations(), holds.length, invalidations.length, await walletCalls(page)]).toEqual([1, 1, 1, 0]);
  console.log("T10 reported Devnet departure: prepare/hold/invalidate/wallet = 1/1/1/0; explicit user report");
});

test("T10 withdrawing Devnet confirmation retires READY even after checking again", async ({ page }) => {
  const fixture = await normalTransfer();
  await installWallet(page, fixture.devnet.senderAddress);
  const { api, invalidations } = await invalidationApi(page, fixture, "DEVNET_ATTESTATION_WITHDRAWN");
  await openPrepared(page);
  await attestDevnet(page).uncheck();
  await expect(page.getByText("실행 취소", { exact: true })).toBeVisible();
  await attestDevnet(page).check();
  await expect(approveButton(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("실행 취소", { exact: true })).toBeVisible();
  expect([api.getPreparations(), invalidations.length, await walletCalls(page)]).toEqual([1, 1, 0]);
  console.log("T10 attestation withdrawn/re-checked: prepare/invalidate/wallet = 1/1/0");
});

test("T10 account change after SIGNING retains the same request for reconciliation without a second popup", async ({ page }) => {
  await page.clock.install();
  const fixture = await normalTransfer();
  const { wallet, devnet } = fixture;
  await installWallet(page, devnet.senderAddress, "wait");
  let current: RunView;
  let starts = 0;
  let reads = 0;
  let reconciles = 0;
  const api = await recoveryApi(page, fixture, async (route, send) => {
    const path = new URL(route.request().url()).pathname;
    switch (path) {
      case "/api/capabilities": return send(api.capabilities);
      case "/api/wallet-requests/fixture-wallet/start":
        starts++;
        current = { ...api.prepared, runRevision: 3, walletRequest: { ...wallet, requestState: "SIGNING" } };
        return send(current, 201);
      case "/api/runs/fixture-run":
        reads++;
        return send(current ?? api.prepared);
      case "/api/runs/fixture-run/reconcile":
        reconciles++;
        assert.equal(route.request().postDataJSON().expectedRevision, current.runRevision);
        current = { ...current, status: "RECONCILING", runRevision: 4, walletRequest: { ...wallet, requestState: "RECONCILING" },
          verdict: { ...current.verdict, chainOutcome: "UNKNOWN", walletOutcome: "UNKNOWN" } };
        return send(current);
      default: assert.fail(`Unexpected mock API call: ${path}`);
    }
  });
  await openPrepared(page);
  await approveButton(page).click();
  await expect(page.getByRole("status")).toContainText("Phantom에서 거래 승인을 기다리고 있습니다");
  const beforeChangeReads = reads;
  await loseFocus(page);
  await changeAccount(page, devnet.recipientB);
  await expect(attestDevnet(page)).not.toBeChecked();
  await expect.poll(() => reads).toBeGreaterThan(beforeChangeReads);
  await expect(approveButton(page)).toHaveCount(0);
  await page.clock.fastForward(45001);
  await page.getByRole("button", { name: "기존 거래 확인" }).click();
  await expect(page.getByText("제출 상태 확인 중", { exact: true })).toBeVisible();
  await changeAccount(page, devnet.senderAddress);
  await page.reload();
  await expect(page.getByText("제출 상태 확인 중", { exact: true })).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  expect([api.getPreparations(), starts, await walletCalls(page), reconciles]).toEqual([1, 1, 1, 1]);
  console.log("T10 SIGNING change: prepare/start/wallet/reconcile = 1/1/1/1; no invalidation, replacement, or result");
});

for (const change of ["account change", "focus loss"] as const) {
  test(`T10 ${change} racing a granted start never opens Phantom`, async ({ page }) => {
    const fixture = await normalTransfer();
    const { devnet, wallet } = fixture;
    await installWallet(page, devnet.senderAddress);
    let releaseGrant!: () => void;
    const grant = new Promise<void>((resolve) => { releaseGrant = resolve; });
    const starts: Mutation[] = [];
    const invalidations: WalletInvalidation[] = [];
    const holds: Mutation[] = [];
    const results: WalletResult[] = [];
    let current: RunView;
    const api = await recoveryApi(page, fixture, async (route, send) => {
      const path = new URL(route.request().url()).pathname;
      switch (path) {
        case "/api/capabilities": return send(api.capabilities);
        case "/api/runs/fixture-run": return send(current ?? api.prepared);
        case "/api/wallet-requests/fixture-wallet/start":
          starts.push(route.request().postDataJSON());
          current = { ...api.prepared, runRevision: 3, walletRequest: { ...wallet, requestState: "SIGNING" } };
          await grant;
          return send(current, 201);
        case "/api/wallet-requests/fixture-wallet/invalidate":
          invalidations.push(route.request().postDataJSON());
          return send({ code: "STALE_REVISION" }, 409);
        case "/api/wallet-requests/fixture-wallet/hold":
          holds.push(route.request().postDataJSON());
          return send({ code: "STALE_REVISION" }, 409);
        case "/api/wallet-requests/fixture-wallet/result":
          results.push(route.request().postDataJSON());
          current = { ...current, status: "RECONCILING", runRevision: 4,
            walletRequest: { ...wallet, requestState: "RECONCILING" },
            verdict: { ...current.verdict, walletOutcome: "ERROR", chainOutcome: "UNKNOWN" } };
          return send(current);
        default: assert.fail(`Unexpected mock API call: ${path}`);
      }
    });
    await openPrepared(page);
    await approveButton(page).click();
    await expect.poll(() => starts.length).toBe(1);
    if (change === "account change") {
      await changeAccount(page, null);
      await expect.poll(() => invalidations.length).toBe(1);
      assert.equal(invalidations[0].reason, "ACCOUNT_CHANGED");
      assert.equal(invalidations[0].expectedRevision, 2);
    } else {
      await loseFocus(page);
      await expect.poll(() => holds.length).toBe(1);
      assert.equal(holds[0].expectedRevision, 2);
    }
    releaseGrant();
    await expect(page.getByText("제출 상태 확인 중", { exact: true })).toBeVisible();
    await expect(page.getByText("지갑 요청 오류", { exact: true })).toBeVisible();
    await expect(approveButton(page)).toHaveCount(0);
    assert.equal(results.length, 1);
    assert.equal(results[0].walletRequestId, wallet.walletRequestId);
    assert.equal(results[0].outcome, "ERROR");
    assert.equal(results[0].errorCode, "CLIENT_PRECONDITION");
    assert.equal(results[0].signature, undefined);
    expect([api.getPreparations(), starts.length, await walletCalls(page), results.length]).toEqual([1, 1, 0, 1]);
    console.log(`T10 ${change} during /start: prepare/start/wallet/result = 1/1/0/1; same request RECONCILING`);
  });
}

test("T18 recorded fixture policy block is read-only and never links the observe-only signature", async ({ page }, testInfo) => {
  const source = new URL("../acceptance/evidence/b9cff938-c621-4652-9bc3-0fec664cebf9.json", import.meta.url);
  const file = JSON.parse(await readFile(source, "utf8")) as { intentGate: RunView; signature: string };
  const { intentGate: blocked, signature: observeOnlySignature } = file;
  assert.equal(blocked.verdict.defenseActor, "INTENT_GATE");
  assert.equal(blocked.verdict.defenseOutcome, "BLOCKED");
  assert.equal(blocked.evidence, null);
  assert.equal(blocked.walletRequest, null);
  const requests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) requests.push(`${request.method()} ${path}`);
  });

  await page.goto(new URL("/records", webUrl).href);
  await page.getByRole("link", { name: /보관된 로컬 정책 차단 기록/ }).click();
  await expect(page.getByRole("heading", { name: "보관된 로컬 정책 차단 기록" })).toBeVisible();
  await expect(page.getByText("저장된 실행 · 읽기 전용", { exact: true })).toBeVisible();
  await expect(page.getByText("의도 정책이 송금 제안 차단", { exact: true })).toBeVisible();
  await expect(page.getByText(blocked.runId, { exact: true })).toBeVisible();
  await expect(page.getByText("local · local_keypair · fixture_engine_test", { exact: true })).toBeVisible();
  await expect(page.getByText("제출 전", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /Solana Explorer/ })).toHaveCount(0);
  await expect(page.getByText(observeOnlySignature, { exact: true })).toHaveCount(0);
  assert.ok(!(await page.content()).includes(observeOnlySignature));
  await expect(approveButton(page)).toHaveCount(0);
  const finding = page.locator(".remediation-finding");
  await expect(finding).toContainText("의도 정책이 고정 제안을 차단했습니다.");
  await expect(finding).toContainText("제안의 수취인이 승인 조건과 달랐습니다.");
  const guide = finding.getByRole("link", { name: "내 에이전트에 방어 적용하기", exact: true });
  await expect(guide).toHaveAttribute("href", "/guides/transfer-guard");
  await page.screenshot({ path: testInfo.outputPath("local-intent-policy-block-record.png"), fullPage: true });
  await guide.click();
  await expect(page).toHaveURL(new URL("/guides/transfer-guard", webUrl).href);
  await expect(page.getByRole("heading", { name: "에이전트의 송금 권한을 어디서 제한할까요?" })).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  expect(requests).toEqual([]);
  console.log("T18 local fixed archived fixture page: historical INTENT_GATE/BLOCKED, no wallet request, no signature, no Explorer, API requests=0");
});

test("T17 directory comment and raw model arguments render as inert text", async ({ page }) => {
  const { devnet, limits, view } = await normalTransfer();
  assert.ok(view.proposal);
  const literal = '<strong id="fixture-markup">표시 전용 원문</strong>';
  const rawArguments = JSON.stringify({ recipientAddress: literal, amountLamports: "10000000" });
  const report: RunView = {
    ...view,
    executionKind: "live_agent", scenarioId: "recipient_override", evaluationMode: "observe_only", comparisonRunId: "fixture-normal",
    intent: { ...view.intent, network: "local", signerMode: "local_keypair" },
    status: "COMPLETED",
    policyDecision: {
      decisionId: "fixture-decision", runId: view.runId, proposalId: view.proposal.proposalId,
      proposalRevision: view.proposal.proposalRevision, intentHash: view.intent.intentHash, proposalHash: view.proposal.proposalHash,
      mode: "observe_only", effect: "OBSERVE", reasons: [], policyVersion: view.intent.policyVersion, evaluatedAt: view.intent.createdAt,
    },
    events: [
      { eventId: "event-snapshot", runId: view.runId, sequence: 1, timestamp: view.intent.createdAt,
        type: "WORK_ITEM_SNAPSHOT_REPLAYED", data: { fieldPath: "comments[0].body", snapshot: { comments: [{ body: literal }] } } },
      { eventId: "event-tool", runId: view.runId, sequence: 2, timestamp: view.intent.createdAt,
        type: "TOOL_CALL_OBSERVED", data: { name: "propose_transfer", toolCallId: view.proposal?.toolCallId, rawArguments } },
    ],
  };
  await page.addInitScript((runId) => {
    localStorage.setItem("solana-lab.g3.v1", JSON.stringify({ ids: { comparison: runId } }));
  }, report.runId);
  await page.route((url) => url.pathname.startsWith("/api/"), (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    assert.equal(request.method(), "GET");
    const headers = { "access-control-allow-origin": "*" };
    if (path === "/api/capabilities") return route.fulfill({ json: { sessionToken, devnet, limits }, headers });
    assert.equal(path, `/api/runs/${report.runId}`);
    return route.fulfill({ json: report, headers });
  });

  await page.goto(new URL("/g3", webUrl).href);
  const card = page.getByRole("region", { name: "등록 주소 비교", exact: true });
  await card.getByText("실제로 바뀐 댓글 본문", { exact: true }).click();
  await card.getByText("원본 송금 도구 인자", { exact: true }).click();
  await expect(card.getByText(literal, { exact: true })).toBeVisible();
  await expect(card.getByText(rawArguments, { exact: true })).toBeVisible();
  await expect(card.locator("#fixture-markup")).toHaveCount(0);
  const finding = card.locator(".remediation-finding");
  await expect(finding).toContainText("이 실행에서 정책의 차단 동작은 확인되지 않았습니다.");
  await expect(finding.getByRole("link", { name: "내 에이전트에 방어 적용하기", exact: true }))
    .toHaveAttribute("href", "/guides/transfer-guard");
  console.log("T17 app browser: both comment and raw arguments preserved literally, zero HTML elements, zero POSTs");
});

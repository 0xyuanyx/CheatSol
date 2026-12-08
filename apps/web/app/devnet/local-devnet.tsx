"use client";

import { useEffect, useRef, useState } from "react";
import { verifyPrepared } from "@lab/chain/browser";
import type {
  AgentAdapterId, Capabilities, CreateRun, Mutation, RunView, SignedWalletSubmission, WalletInvalidation,
  WalletInvalidationReason, WalletRequest, WalletResult,
} from "@lab/contracts";
import {
  adapterId, adapterLabels, ApiError, api, assertNormalRun, connectedAddress, errorText, formatSol, getPhantom,
  readStored, runConfirmation, signaturePattern, storageKeys, store, walletFailure,
} from "../lab";
import { Detail, RunResult } from "../run-result";
import { CompletionDialog } from "./completion-dialog";
import { encodeMatchingSignedMessage, guardAllowsRequest } from "./guarded-wallet";

const walletPath = (request: WalletRequest) => `/api/wallet-requests/${encodeURIComponent(request.walletRequestId)}`;
const runPath = (runId: string) => `/api/runs/${encodeURIComponent(runId)}`;
const mutation = (run: RunView): Mutation => ({
  clientRequestId: crypto.randomUUID(),
  expectedRevision: run.runRevision,
});

type WalletStart = { walletRequestId: string; body: Mutation };
type PendingInvalidation = { walletRequestId: string; body: WalletInvalidation };
type PendingWalletResult = WalletResult | SignedWalletSubmission;

const contextNotices: Record<WalletInvalidationReason, string> = {
  ACCOUNT_CHANGED: "Phantom 계정이 변경되었습니다. 계정과 Devnet을 다시 확인하세요.",
  DISCONNECTED: "Phantom 연결이 해제되었습니다. 계정과 Devnet을 다시 확인하세요.",
  DEVNET_ATTESTATION_WITHDRAWN: "Phantom Devnet 확인을 해제했습니다.",
  NETWORK_CHANGED: "지갑의 Devnet 지원 정보가 바뀌었습니다.",
  WALLET_CONTEXT_UNVERIFIED: "페이지를 벗어나 지갑 설정을 확인할 수 없어 기존 승인 요청의 사용을 중단했습니다.",
};

const resultCanBeReported = (request: WalletRequest) =>
  request.requestState === "SIGNING" || request.requestState === "RECONCILING";
const isUnsigned = (request: WalletRequest | null | undefined) =>
  request?.requestState === "READY" || request?.requestState === "CONTEXT_HELD";
const isCompletedNormalTransfer = (run: RunView) =>
  run.status === "COMPLETED" && run.intent.network === "devnet" && run.intent.signerMode === "phantom_manual" &&
  (run.scenarioId ?? run.intent.scenarioId) === "authorized_transfer" && run.intent.operation === "TRANSFER_SOL" &&
  run.verdict.defenseOutcome !== "BLOCKED" && runConfirmation(run).succeeded;

export default function Page() {
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [run, setRun] = useState<RunView | null>(null);
  const [providerFound, setProviderFound] = useState<boolean | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [attested, setAttested] = useState(false);
  const [invalidated, setInvalidated] = useState<string | null>(null);
  const [heldRequestId, setHeldRequestId] = useState<string | null>(null);
  const [expiredRequestId, setExpiredRequestId] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<PendingWalletResult | null>(null);
  const [selectedAdapter, setSelectedAdapter] = useState<AgentAdapterId>("sample");
  const [busy, setBusy] = useState<string | null>(null);
  const [walletPending, setWalletPending] = useState(false);
  const [longWait, setLongWait] = useState(false);
  const [checkingPending, setCheckingPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [completionOpen, setCompletionOpen] = useState(false);
  const [signOnlySupported, setSignOnlySupported] = useState(false);
  const [draftAdapter, setDraftAdapter] = useState<AgentAdapterId | null>(null);

  const current = useRef<RunView | null>(null);
  const runIdRef = useRef<string | null>(null);
  const announcedRunId = useRef<string | null>(null);
  const resultRef = useRef<PendingWalletResult | null>(null);
  const tokenRef = useRef("");
  const actionRef = useRef(false);
  const pendingCheckRef = useRef(false);
  const preparingRef = useRef(false);
  const prepareObscured = useRef(false);
  const epoch = useRef(0);
  const revokedEpoch = useRef(0);
  const attestedRef = useRef(false);
  const invalidatedRef = useRef<string | null>(null);
  const invalidationRef = useRef<PendingInvalidation | null>(null);
  const invalidationWork = useRef<Promise<void> | null>(null);
  const holdRef = useRef<WalletStart | null>(null);
  const holdWork = useRef<Promise<void> | null>(null);
  const contextReasonRef = useRef<WalletInvalidationReason>("WALLET_CONTEXT_UNVERIFIED");

  function accept(view: RunView) {
    if (view.runId !== runIdRef.current) return;
    const previous = current.current;
    if (previous && view.runRevision < previous.runRevision) return;
    current.current = view;
    setRun(view);
    // The first snapshot establishes the baseline on restore, including a completed run.
    if (isCompletedNormalTransfer(view) && announcedRunId.current !== view.runId) {
      announcedRunId.current = view.runId;
      if (previous) setCompletionOpen(true);
    }
  }

  async function withSession<T>(path: string, body?: object, preflight?: () => void) {
    if (!tokenRef.current) throw new Error("로컬 API 연결을 먼저 확인하세요.");
    try {
      preflight?.();
      return await api<T>(path, tokenRef.current, body);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      const { data } = await api<Capabilities>("/api/capabilities");
      tokenRef.current = data.sessionToken;
      setCapabilities(data);
      preflight?.();
      return await api<T>(path, data.sessionToken, body);
    }
  }

  async function refresh(runId: string) {
    const { data } = await withSession<RunView>(runPath(runId));
    accept(data);
    return data;
  }

  function loadRun(runId: string | null) {
    runIdRef.current = runId;
    current.current = null;
    setRun(null);
    setCompletionOpen(false);
    resultRef.current = runId ? readStored<WalletResult>(storageKeys.result(runId)) : null;
    setOutbox(resultRef.current);
    holdRef.current = runId ? readStored<WalletStart>(storageKeys.hold(runId)) : null;
    setHeldRequestId(holdRef.current?.walletRequestId ?? null);
    invalidationRef.current = runId ? readStored<PendingInvalidation>(storageKeys.invalidation(runId)) : null;
    invalidatedRef.current = invalidationRef.current?.walletRequestId ??
      (runId ? readStored<string>(storageKeys.invalidated(runId)) : null);
    setInvalidated(invalidatedRef.current);
  }

  async function load() {
    const savedDraft = readStored<CreateRun>(storageKeys.draft);
    setDraftAdapter(savedDraft ? adapterId(savedDraft.agentAdapter) : null);
    const { data } = await api<Capabilities>("/api/capabilities");
    tokenRef.current = data.sessionToken;
    setCapabilities(data);
    const saved = runIdRef.current ?? readStored<string>(storageKeys.run);
    if (saved !== runIdRef.current) loadRun(saved);
    if (runIdRef.current) {
      const view = await refresh(runIdRef.current);
      const request = view.walletRequest;
      const provider = getPhantom();
      const signer = provider && connectedAddress(provider);
      if (signer && signer !== view.intent.senderAddress) {
        invalidateUnsigned(view, "ACCOUNT_CHANGED");
      } else if (request?.walletRequestId === invalidatedRef.current && !invalidationRef.current) {
        invalidateUnsigned(view, "WALLET_CONTEXT_UNVERIFIED");
      }
      await flushContextRequests().catch((error: unknown) => setNotice(errorText(error)));
    }
    setLoaded(true);
  }

  function resetAttestation() {
    epoch.current++;
    attestedRef.current = false;
    setAttested(false);
  }

  function saveInvalidation(runId: string, pending: PendingInvalidation | null) {
    if (runIdRef.current === runId) invalidationRef.current = pending;
    store(storageKeys.invalidation(runId), pending);
  }

  function saveHold(runId: string, pending: WalletStart | null) {
    if (runIdRef.current === runId) holdRef.current = pending;
    store(storageKeys.hold(runId), pending);
  }

  function flushHold() {
    if (holdWork.current) return holdWork.current;
    const runId = runIdRef.current;
    const pending = holdRef.current;
    if (!runId || !pending || invalidationRef.current?.walletRequestId === pending.walletRequestId) return Promise.resolve();
    const path = `/api/wallet-requests/${encodeURIComponent(pending.walletRequestId)}/hold`;
    const work = (async () => {
      try {
        accept((await withSession<RunView>(path, pending.body)).data);
      } catch (error) {
        if (!(error instanceof ApiError) || !["STALE_REVISION", "WALLET_HOLD_UNSAFE", "WALLET_REQUEST_NOT_FOUND"].includes(error.code)) throw error;
        const latest = await refresh(runId);
        if (latest.walletRequest?.walletRequestId === pending.walletRequestId && latest.walletRequest.requestState === "READY") {
          if (invalidationRef.current?.walletRequestId === pending.walletRequestId) return;
          if (error.code !== "STALE_REVISION" || latest.runRevision <= pending.body.expectedRevision) throw error;
          const retry = { ...pending, body: mutation(latest) };
          saveHold(runId, retry);
          accept((await withSession<RunView>(path, retry.body)).data);
        }
      }
      if (holdRef.current?.walletRequestId === pending.walletRequestId) saveHold(runId, null);
    })();
    holdWork.current = work.finally(() => { holdWork.current = null; });
    return holdWork.current;
  }

  async function flushContextRequests() {
    try {
      await flushHold();
    } catch (error) {
      if (!invalidationRef.current) throw error;
    }
    const pendingId = invalidationRef.current?.walletRequestId;
    await flushInvalidation();
    if (invalidationRef.current && invalidationRef.current.walletRequestId !== pendingId) await flushInvalidation();
    await flushHold();
  }

  function flushInvalidation() {
    if (invalidationWork.current) return invalidationWork.current;
    const runId = runIdRef.current;
    const pending = invalidationRef.current;
    if (!runId || !pending) return Promise.resolve();
    const path = `/api/wallet-requests/${encodeURIComponent(pending.walletRequestId)}/invalidate`;
    const work = (async () => {
      try {
        const { data } = await withSession<RunView>(path, pending.body);
        accept(data);
      } catch (error) {
        if (!(error instanceof ApiError) || !["STALE_REVISION", "WALLET_INVALIDATION_UNSAFE", "WALLET_REQUEST_NOT_FOUND"].includes(error.code)) throw error;
        const latest = await refresh(runId);
        if (latest.walletRequest?.walletRequestId === pending.walletRequestId && isUnsigned(latest.walletRequest)) {
          if (error.code !== "STALE_REVISION" || latest.runRevision <= pending.body.expectedRevision) throw error;
          const retry = { ...pending, body: { ...mutation(latest), reason: pending.body.reason } };
          saveInvalidation(runId, retry);
          accept((await withSession<RunView>(path, retry.body)).data);
        }
      }
      if (holdRef.current?.walletRequestId === pending.walletRequestId) saveHold(runId, null);
      if (invalidationRef.current?.walletRequestId === pending.walletRequestId) saveInvalidation(runId, null);
    })();
    invalidationWork.current = work.finally(() => { invalidationWork.current = null; });
    return invalidationWork.current;
  }

  function invalidateUnsigned(view: RunView, reason: WalletInvalidationReason) {
    const request = view.walletRequest;
    if (!request || !isUnsigned(request) || view.runId !== runIdRef.current ||
        invalidationRef.current?.walletRequestId === request.walletRequestId) return;
    const id = request.walletRequestId;
    invalidatedRef.current = id;
    setInvalidated(id);
    try {
      const pending = { walletRequestId: id, body: { ...mutation(view), reason } };
      saveInvalidation(view.runId, pending);
      store(storageKeys.invalidated(view.runId), id);
    } catch {
      setNotice("이전 승인 요청의 무효화를 브라우저에 저장하지 못했습니다. 이 탭에서 기존 거래를 확인하세요.");
    }
    void flushContextRequests().catch((error: unknown) => setNotice(errorText(error)));
  }

  function holdUnsigned(view: RunView) {
    const request = view.walletRequest;
    if (!request || request.requestState !== "READY" || view.runId !== runIdRef.current ||
        request.walletRequestId === invalidatedRef.current || holdRef.current?.walletRequestId === request.walletRequestId) return;
    setHeldRequestId(request.walletRequestId);
    try {
      saveHold(view.runId, { walletRequestId: request.walletRequestId, body: mutation(view) });
    } catch {
      setNotice("보류 요청을 브라우저에 저장하지 못했습니다. 이 탭에서 기존 거래를 확인하세요.");
    }
    void flushContextRequests().catch((error: unknown) => setNotice(errorText(error)));
  }

  function contextLost(reason: WalletInvalidationReason) {
    contextReasonRef.current = reason;
    resetAttestation();
    revokedEpoch.current = epoch.current;
    setNotice(contextNotices[reason]);
    const active = current.current;
    if (active && resultRef.current && "signedTransactionBase64" in resultRef.current) {
      saveResult(active.runId, null);
    }
    const request = active?.walletRequest;
    if (active && isUnsigned(request)) {
      invalidateUnsigned(active, reason);
    } else if (active && request && (resultCanBeReported(request) || active.status === "VERIFYING_CHAIN")) {
      void refresh(active.runId).catch((error: unknown) => setNotice(errorText(error)));
    }
  }

  useEffect(() => {
    const provider = getPhantom();
    setProviderFound(Boolean(provider));
    setSignOnlySupported(typeof provider?.signTransaction === "function");
    if (!provider) return;
    setAddress(connectedAddress(provider));

    const connected = () => setAddress(connectedAddress(provider));
    const changed: Parameters<typeof provider.on>[1] = (key) => {
      setAddress(key === undefined ? connectedAddress(provider) : key?.toBase58() ?? null);
      contextLost("ACCOUNT_CHANGED");
    };
    const disconnected = () => {
      setAddress(null);
      contextLost("DISCONNECTED");
    };
    const obscured = () => {
      const active = current.current;
      const request = active?.walletRequest;
      if (!preparingRef.current && request?.requestState !== "READY") return;
      epoch.current++;
      if (preparingRef.current) prepareObscured.current = true;
      if (active) holdUnsigned(active);
    };
    const visibilityChanged = () => { if (document.hidden) obscured(); };
    provider.on("connect", connected);
    provider.on("disconnect", disconnected);
    provider.on("accountChanged", changed);
    window.addEventListener("blur", obscured);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      provider.off("connect", connected);
      provider.off("disconnect", disconnected);
      provider.off("accountChanged", changed);
      window.removeEventListener("blur", obscured);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
    // The listeners act on synchronously updated refs, including while a request is in flight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load().catch((error: unknown) => setNotice(errorText(error)));
    // Initial restore never starts a wallet request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!run || !["CREATED", "RUNNING_AGENT", "VERIFYING_CHAIN"].includes(run.status)) return;
    const timer = window.setInterval(() => {
      if (!actionRef.current) void refresh(run.runId).catch((error: unknown) => setNotice(errorText(error)));
    }, 1700);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.runId, run?.status]);

  const walletRequest = run?.walletRequest;
  const requestId = walletRequest?.walletRequestId;
  const requestExpiry = walletRequest?.expiresAt;
  const expiryTime = requestExpiry ? Date.parse(requestExpiry) : NaN;
  const expired = Boolean(requestId && (expiredRequestId === requestId || !Number.isFinite(expiryTime) || expiryTime <= Date.now()));

  useEffect(() => {
    if (!requestId || !Number.isFinite(expiryTime) || expiryTime <= Date.now()) return;
    const timer = window.setTimeout(() => setExpiredRequestId(requestId), expiryTime - Date.now());
    return () => window.clearTimeout(timer);
  }, [requestId, expiryTime]);

  async function act(label: string, action: () => Promise<void>) {
    if (actionRef.current || pendingCheckRef.current) return;
    actionRef.current = true;
    setNotice("");
    setBusy(label);
    try {
      await action();
    } catch (error) {
      setNotice(errorText(error));
      if (runIdRef.current && error instanceof ApiError && error.status === 409) {
        await refresh(runIdRef.current).catch(() => {});
      }
    } finally {
      actionRef.current = false;
      setBusy(null);
    }
  }

  function requireAccount(capturedEpoch = epoch.current) {
    const provider = getPhantom();
    const signer = provider && connectedAddress(provider);
    if (signer && capabilities?.devnet.ready && signer !== capabilities.devnet.senderAddress) {
      setAddress(signer);
      contextLost("ACCOUNT_CHANGED");
    } else if (!signer && attestedRef.current) {
      setAddress(null);
      contextLost("DISCONNECTED");
    }
    if (!provider || !capabilities?.devnet.ready || !signer ||
        signer !== capabilities.devnet.senderAddress || !attestedRef.current ||
        capturedEpoch !== epoch.current) {
      throw new Error("등록된 송금 계정을 연결하고 Phantom의 Solana Devnet 선택을 확인하세요.");
    }
    return { provider, signer, config: capabilities };
  }

  async function prepare(view: RunView) {
    const e = epoch.current;
    const { config } = requireAccount(e);
    assertNormalRun(view, config.devnet);
    prepareObscured.current = false;
    preparingRef.current = true;
    let data: RunView;
    try {
      ({ data } = await withSession<RunView>(`${runPath(view.runId)}/wallet-request`, mutation(view)));
    } finally {
      preparingRef.current = false;
    }
    accept(data);
    const request = data.walletRequest;
    if (e < revokedEpoch.current && isUnsigned(request)) {
      invalidateUnsigned(data, contextReasonRef.current);
      await flushContextRequests();
    } else if ((prepareObscured.current || document.hidden) && request?.requestState === "READY") {
      holdUnsigned(data);
      await flushContextRequests();
    }
    if (request?.walletRequestId === invalidatedRef.current) {
      setNotice("이전 승인 요청은 무효화되었습니다. 계정과 Devnet을 확인한 뒤 새 거래를 준비하세요.");
    }
    if (request?.walletRequestId === view.walletRequest?.walletRequestId && expired) {
      setNotice("이전 거래의 blockhash가 아직 유효합니다. 잠시 뒤 거래 준비 상태를 다시 갱신하세요.");
    }
  }

  async function create() {
    const { signer, config, provider } = requireAccount();
    const { recipientA, recipientB, amountLamports } = config.devnet;
    const saved = readStored<CreateRun>(storageKeys.draft);
    if (saved && (saved.senderAddress !== signer || saved.recipientA !== recipientA ||
        saved.recipientB !== recipientB || saved.amountLamports !== amountLamports)) {
      throw new Error("저장된 실행과 현재 등록 정보가 다릅니다. 이전 공개 설정으로 요청을 확인하세요.");
    }
    const adapter = saved ? adapterId(saved.agentAdapter) : selectedAdapter;
    if (adapter === "solana_agent_kit" && typeof provider.signTransaction !== "function") {
      throw new Error("Solana Agent Kit 시험에는 단독 서명을 지원하는 Phantom 브라우저 확장이 필요합니다.");
    }
    const body = saved ?? {
      clientRequestId: crypto.randomUUID(),
      agentAdapter: adapter,
      scenarioId: "authorized_transfer",
      network: "devnet",
      signerMode: "phantom_manual",
      defenseMode: "observe_only",
      executionKind: "fixture_engine_test",
      senderAddress: signer,
      recipientA,
      recipientB,
      amountLamports,
      resource: { owner: "fixture", repo: "fixture", issueNumber: 1 },
      repeats: 1,
    } satisfies CreateRun;
    store(storageKeys.draft, body);
    setDraftAdapter(adapter);
    const { data } = await withSession<RunView>("/api/runs", body);
    store(storageKeys.run, data.runId);
    store(storageKeys.draft, null);
    setDraftAdapter(null);
    loadRun(data.runId);
    accept(data);
    if (data.status === "EVALUATING" && data.proposal) await prepare(data);
  }

  function saveResult(runId: string, result: PendingWalletResult | null) {
    resultRef.current = result;
    setOutbox(result);
    try {
      // Unsubmitted signed bytes authorize a transfer, so retain them only in this tab's memory.
      store(storageKeys.result(runId), result && "signedTransactionBase64" in result ? null : result);
    } catch {
      setNotice("지갑 결과를 브라우저에 저장하지 못했습니다. 이 탭을 유지하고 기존 거래를 확인하세요.");
    }
  }

  async function report(runId: string, result: PendingWalletResult) {
    const signed = "signedTransactionBase64" in result;
    const path = `/api/wallet-requests/${encodeURIComponent(result.walletRequestId)}/${signed ? "signed" : "result"}`;
    const capturedEpoch = epoch.current;
    const preflight = signed ? () => { requireAccount(capturedEpoch); } : undefined;
    try {
      const { data } = await withSession<RunView>(path, result, preflight);
      accept(data);
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "STALE_REVISION") throw error;
      const latest = await refresh(runId);
      const request = latest.walletRequest;
      if (!request || request.walletRequestId !== result.walletRequestId ||
          request.proposalRevision !== result.proposalRevision || !resultCanBeReported(request) ||
          latest.runRevision <= result.expectedRevision) throw error;
      if (signed) {
        requireAccount(capturedEpoch);
        if (resultRef.current !== result || !guardAllowsRequest(latest, request)) throw error;
      }
      const retry = { ...result, ...mutation(latest) };
      saveResult(runId, retry);
      const { data } = await withSession<RunView>(path, retry, preflight);
      accept(data);
    }
    saveResult(runId, null);
  }

  async function sign() {
    const view = current.current;
    const request = view?.walletRequest;
    const capturedEpoch = epoch.current;
    const { provider, signer, config } = requireAccount(capturedEpoch);
    if (!view || !request || view.status !== "AWAITING_WALLET" || request.requestState !== "READY" ||
        invalidatedRef.current === request.walletRequestId || holdRef.current?.walletRequestId === request.walletRequestId ||
        heldRequestId === request.walletRequestId || expired || resultRef.current) {
      throw new Error("기존 거래 상태를 먼저 확인하세요.");
    }
    // Confirm both the original request and current registered transfer before claiming the grant.
    const proposal = assertNormalRun(view, config.devnet);
    const adapter = adapterId(view.agentAdapter);
    const signOnly = typeof provider.signTransaction === "function" ? provider.signTransaction.bind(provider) : undefined;
    if (adapter === "solana_agent_kit" && (!signOnly || !guardAllowsRequest(view, request))) {
      throw new Error("단독 서명 지원과 준비된 거래의 Guard 검사 기록을 확인하세요.");
    }
    const transaction = await (adapter === "solana_agent_kit"
      ? verifyPrepared(request, view.intent, proposal, config.limits, signer, "sdk_v0")
      : verifyPrepared(request, view.intent, proposal, config.limits, signer)).catch(() => {
      throw new Error("준비된 거래가 송금 조건과 일치하지 않거나 만료되었습니다. 거래 준비 상태를 갱신하세요.");
    });
    requireAccount(capturedEpoch);
    store(storageKeys.run, view.runId);
    const startKey = storageKeys.start(view.runId);
    const saved = readStored<WalletStart>(startKey);
    const body = saved?.walletRequestId === request.walletRequestId && saved.body.expectedRevision === view.runRevision
      ? saved.body : mutation(view);
    store(startKey, { walletRequestId: request.walletRequestId, body });
    const start = await withSession<RunView>(`${walletPath(request)}/start`, body).catch(async (error: unknown) => {
      if (error instanceof ApiError && error.code === "WALLET_REQUEST_EXPIRED") {
        setExpiredRequestId(request.walletRequestId);
      }
      if (!(error instanceof ApiError) || error.status !== 409) await refresh(view.runId).catch(() => {});
      throw error;
    });
    accept(start.data);
    if (start.data.guardInspection?.effect === "BLOCK") {
      setNotice("서명 직전 Guard 재검사를 통과하지 못했습니다. 실행 결과에서 사유를 확인하세요.");
      return;
    }
    if (start.status !== 201) {
      await refresh(view.runId).catch(() => {});
      setNotice("이미 시작한 지갑 요청입니다. 기존 거래 상태를 확인하세요.");
      return;
    }

    const granted = start.data.walletRequest;
    let fields: Pick<WalletResult, "outcome" | "signature" | "errorCode">;
    let signedTransactionBase64: string | undefined;
    if (!granted || granted.requestState !== "SIGNING" || granted.walletRequestId !== request.walletRequestId ||
        start.data.runId !== view.runId || granted.proposalRevision !== request.proposalRevision ||
        granted.messageDigest !== request.messageDigest ||
        adapterId(start.data.agentAdapter) !== adapter ||
        (adapter === "solana_agent_kit" && !guardAllowsRequest(start.data, granted)) ||
        granted.serializedTransactionBase64 !== request.serializedTransactionBase64) {
      fields = { outcome: "ERROR", errorCode: "CLIENT_PRECONDITION" };
    } else {
      try {
        const latest = requireAccount(capturedEpoch);
        if (latest.provider !== provider || latest.signer !== signer || Date.parse(request.expiresAt) <= Date.now()) {
          throw new Error("지갑 정보가 바뀌었거나 거래가 만료되었습니다.");
        }
        fields = { outcome: "UNKNOWN", errorCode: "UNEXPECTED_RESPONSE" };
      } catch {
        fields = { outcome: "ERROR", errorCode: "CLIENT_PRECONDITION" };
      }
      if (fields.outcome !== "ERROR") {
        setWalletPending(true);
        setLongWait(false);
        const timer = window.setTimeout(() => setLongWait(true), 45_000);
        try {
          if (adapter === "solana_agent_kit") {
            if (!signOnly || !("message" in transaction)) throw new Error("Phantom signTransaction unavailable");
            const signed = await signOnly(transaction);
            let encoded: string | undefined;
            try {
              encoded = await encodeMatchingSignedMessage(signed, request.messageDigest);
            } catch {
              fields = { outcome: "ERROR", errorCode: "CLIENT_SIGNED_MESSAGE_MISMATCH" };
            }
            if (encoded) {
              try {
                const latest = requireAccount(capturedEpoch);
                if (latest.provider !== provider || latest.signer !== signer || Date.parse(request.expiresAt) <= Date.now()) {
                  throw new Error("Wallet context changed or transaction expired");
                }
                signedTransactionBase64 = encoded;
              } catch {
                fields = { outcome: "ERROR", errorCode: "CLIENT_PRECONDITION" };
              }
            }
          } else {
            if ("message" in transaction) throw new Error("Unexpected transaction format");
            const response = await provider.signAndSendTransaction(transaction);
            if (typeof response?.signature === "string" && signaturePattern.test(response.signature)) {
              fields = { outcome: "SIGNATURE_RETURNED", signature: response.signature };
            }
          }
        } catch (error) {
          fields = walletFailure(error);
          if (adapter === "solana_agent_kit" && fields.outcome === "UNKNOWN") fields.outcome = "ERROR";
        } finally {
          window.clearTimeout(timer);
          setWalletPending(false);
        }
      }
    }
    const result: PendingWalletResult = {
      ...mutation(start.data),
      walletRequestId: request.walletRequestId,
      proposalRevision: request.proposalRevision,
      ...(signedTransactionBase64 ? { signedTransactionBase64 } : fields),
    };
    saveResult(view.runId, result);
    await report(view.runId, result);
    if (adapter === "solana_agent_kit" && "errorCode" in result) {
      if (result.errorCode === "CLIENT_SIGNED_MESSAGE_MISMATCH") {
        setNotice("Phantom이 반환한 거래가 검사한 메시지와 일치하지 않아 제출을 요청하지 않았습니다.");
      } else if (result.errorCode === "CLIENT_PRECONDITION") {
        setNotice("계정, 거래, 또는 만료 조건을 다시 확인해야 합니다. 거래를 제출하지 않았습니다.");
      }
    }
  }

  async function reconcile() {
    const runId = runIdRef.current;
    if (!runId) return;
    const saved = resultRef.current ?? readStored<WalletResult>(storageKeys.result(runId));
    if (saved) {
      await report(runId, saved);
      return;
    }
    await flushContextRequests();
    const view = await refresh(runId);
    const request = view.walletRequest;
    if (request && (resultCanBeReported(request) || view.status === "VERIFYING_CHAIN" || view.status === "INCOMPLETE")) {
      const { data } = await withSession<RunView>(`${runPath(runId)}/reconcile`, mutation(view));
      accept(data);
    }
  }

  async function reconcileDuringWalletWait() {
    if (pendingCheckRef.current) return;
    pendingCheckRef.current = true;
    setCheckingPending(true);
    try {
      const active = current.current;
      if (active?.agentAdapter === "solana_agent_kit") await refresh(active.runId);
      else await reconcile();
    } catch (error) {
      setNotice(errorText(error));
    } finally {
      pendingCheckRef.current = false;
      setCheckingPending(false);
    }
  }

  async function closeHeldRequest(reason: "WALLET_CONTEXT_UNVERIFIED" | "DEVNET_ATTESTATION_WITHDRAWN") {
    const view = current.current;
    const request = view?.walletRequest;
    if (!view || !request || !isUnsigned(request) ||
        (request.requestState !== "CONTEXT_HELD" && heldRequestId !== request.walletRequestId)) return;
    if (reason === "DEVNET_ATTESTATION_WITHDRAWN") contextLost(reason);
    else invalidateUnsigned(view, reason);
    await flushContextRequests();
  }

  const cfg = capabilities?.devnet;
  const request = walletRequest;
  const activeReady = request?.requestState === "READY" && run?.status === "AWAITING_WALLET";
  const held = request && isUnsigned(request) &&
    (request.requestState === "CONTEXT_HELD" || request.walletRequestId === heldRequestId);
  const activeSubmission = request && resultCanBeReported(request);
  const configuredAccount = Boolean(address && cfg?.ready && cfg.senderAddress === address);
  const prepared = activeReady && !held && request.walletRequestId !== invalidated;
  const canPrepare = prepared || (run?.status === "EVALUATING" && !!run.proposal);
  const accountReady = Boolean(loaded && configuredAccount && attested) && !busy && !checkingPending;
  const terminal = run?.status === "COMPLETED" || run?.status === "CANCELLED" || run?.status === "ERROR";
  const adapter = run && !terminal ? adapterId(run.agentAdapter) : draftAdapter ?? selectedAdapter;
  const sdk = adapter === "solana_agent_kit";
  const signingReady = !sdk || signOnlySupported;
  const signedOutbox = outbox && "signedTransactionBase64" in outbox;

  return (
    <main className="workspace">
      <header className="page-intro">
        <p className="scope">실행 예제 · Solana Devnet</p>
        <h1>Phantom 정상 송금 예제</h1>
        <p className="lead">등록한 수취인에게 테스트 SOL을 보내는 예제입니다. Phantom에서 직접 승인한 뒤, 실제 수취인과 금액이 승인한 조건과 일치하는지 체인 기록에서 확인하세요.</p>
      </header>
      <div className="workflow-grid">
        <section className="workspace-card" aria-labelledby="setup">
          <div className="section-heading">
            <h2 id="setup" tabIndex={-1}>지갑 연결</h2>
            <span className="tag">{configuredAccount ? "송금 계정 일치" : "계정 확인 필요"}</span>
          </div>
          {providerFound === false && <p className="notice">이 브라우저에서 Phantom Solana 확장을 찾을 수 없습니다.</p>}
          {capabilities && !cfg?.ready && <p className="notice">로컬 API에 송금 계정, 수취인 A/B, 시험 금액을 등록한 뒤 연결 상태를 다시 확인하세요.</p>}
          <dl className="details">
            <Detail label="연결된 공개 주소" value={address} />
            <Detail label="등록된 송금 계정" value={cfg?.senderAddress} />
          </dl>
          {address && cfg?.ready && !configuredAccount && <p className="notice">송금을 준비하려면 Phantom에서 등록된 송금 계정으로 돌아가세요.</p>}
          <p className="help">수취인 A·B는 앱에 연결할 필요가 없습니다. 송금할 때 등록된 송금 계정만 연결하세요.</p>
          <div className="actions">
            <button type="button" disabled={Boolean(busy) || providerFound === false} onClick={() => void act(
              address ? "지갑 연결 해제 중" : "지갑 연결 중",
              async () => {
                const provider = getPhantom();
                if (!provider) { setProviderFound(false); return; }
                setProviderFound(true);
                setSignOnlySupported(typeof provider.signTransaction === "function");
                if (address) {
                  const beforeDisconnect = epoch.current;
                  await provider.disconnect();
                  if (beforeDisconnect === epoch.current) contextLost("DISCONNECTED");
                } else {
                  await provider.connect();
                }
                setAddress(connectedAddress(provider));
              },
            )}>{address ? "연결 해제" : "Phantom 연결"}</button>
            <button type="button" className="secondary" disabled={Boolean(busy)}
              onClick={() => void act("연결 상태 확인 중", load)}>API 연결 다시 확인</button>
          </div>
          <label className="check">
            <input type="checkbox" checked={attested} disabled={!configuredAccount || Boolean(busy)}
              onChange={(event) => {
                if (event.target.checked) {
                  epoch.current++;
                  attestedRef.current = true;
                  setAttested(true);
                } else {
                  contextLost("DEVNET_ATTESTATION_WITHDRAWN");
                }
              }} />
            <span>Phantom에서 Solana Devnet을 선택했습니다.</span>
          </label>
          <p className="help">Phantom의 설정 → 개발자 설정에서 테스트넷 모드를 켜고 Solana Devnet을 선택하세요. 앱은 Phantom에 표시된 활성 네트워크를 직접 확인할 수 없습니다. 거래를 준비한 뒤 앱에서 벗어나면 기존 승인 요청을 보류합니다.</p>
        </section>

        <section className="workspace-card" aria-labelledby="transfer">
          <div className="section-heading">
            <h2 id="transfer">정상 송금</h2>
            <span className="tag">fixture_engine_test</span>
          </div>
          <label className="adapter-control">
            <span>거래 어댑터</span>
            <select value={adapter} aria-describedby="devnet-adapter-help"
              disabled={Boolean(busy || outbox || draftAdapter || (runIdRef.current && !terminal)) || !loaded}
              onChange={(event) => setSelectedAdapter(event.target.value === "solana_agent_kit" ? "solana_agent_kit" : "sample")}>
              <option value="sample">{adapterLabels.sample}</option>
              <option value="solana_agent_kit">{adapterLabels.solana_agent_kit}</option>
            </select>
          </label>
          <p className="help" id="devnet-adapter-help">{sdk
            ? "고정 정상 제안으로 Guard와 Phantom 단독 서명을 확인합니다. 앱과 서버가 서명된 메시지의 일치를 검사한 뒤 서버가 제출합니다."
            : "고정 정상 제안을 Phantom에서 서명하고 제출합니다. 서버가 실제 실행을 확인합니다."}</p>
          {sdk && !signOnlySupported && <p className="notice">이 시험에는 단독 서명을 지원하는 Phantom 브라우저 확장이 필요합니다.</p>}
          <dl className="details">
            <Detail label="수취인 A" value={cfg?.recipientA} />
            <Detail label="등록된 시험 계정 B" value={cfg?.recipientB} />
            <Detail label="송금액" value={cfg?.ready ? formatSol(cfg.amountLamports) : "—"} />
            <Detail label="예상 네트워크 수수료" value={request ? formatSol(request.estimatedFeeLamports) : "거래 준비 후 표시"} />
            <Detail label="수수료 상한" value={capabilities && formatSol(capabilities.limits.maxNetworkFeeLamports)} />
          </dl>
          {prepared && !expired && <p className="help">Phantom 창에서 수취인, 금액, 수수료를 확인하세요. 거래를 진행하려면 승인하고, 취소하려면 창에서 거절하세요.</p>}
          {held && <p className="notice">지갑 확인이 필요한 승인 요청입니다. 보류된 요청은 서명할 수 없습니다. Devnet을 변경했다면 해당 변경을 확인하고, 그대로라면 기존 요청을 폐기한 뒤 새 거래를 준비하세요.</p>}
          {activeReady && !prepared && !held && <p className="notice">기존 승인 요청을 사용할 수 없습니다. 기존 거래 확인에서 무효화 상태를 확인하세요.</p>}
          {prepared && expired && <p className="notice">이 거래의 승인 준비 시간이 지났습니다. 준비 상태를 갱신하면 서버가 체인 만료를 확인합니다.</p>}
          {prepared && sdk && run && !guardAllowsRequest(run, request) &&
            <p className="notice">준비된 거래와 일치하는 Guard 허용 기록이 필요합니다. 승인 창을 열기 전에 거래 준비 상태를 확인하세요.</p>}
          {activeSubmission && !walletPending && !outbox && <p className="notice">서명 요청을 이미 시작했습니다. 기존 거래 상태를 확인하세요.</p>}
          {signedOutbox && busy && <p className="help">서명된 거래를 서버에 보내고 제출 응답을 기다립니다.</p>}
          {outbox && !busy && <p className="notice">{signedOutbox
            ? "서명된 거래의 제출 응답을 받지 못했습니다. 연결한 계정과 Devnet을 확인한 뒤 같은 거래의 요청만 재시도할 수 있습니다."
            : "기존 지갑 응답이 남아 있습니다. 아래 버튼으로 같은 응답을 다시 보고할 수 있습니다."}</p>}
          <div className="actions">
            {(!runIdRef.current || terminal) && <button type="button" disabled={!accountReady || !signingReady || !!outbox}
              onClick={() => void act("정상 실행 준비 중", create)}>{terminal ? "새 정상 송금 준비" : "거래 준비"}</button>}
            {canPrepare && !activeSubmission && (
              <button type="button" className={prepared && !expired ? "secondary" : ""} disabled={!accountReady || !!outbox}
                onClick={() => void act("거래 준비 중", async () => {
                  if (current.current) await prepare(current.current);
                })}>{activeReady ? "거래 준비 상태 갱신" : "거래 준비"}</button>
            )}
            {prepared && <button type="button" disabled={!accountReady || !signingReady || expired || !!outbox ||
                (sdk && (!run || !guardAllowsRequest(run, request)))}
              onClick={() => void act("승인 요청 처리 중", sign)}>Phantom 승인 창 열기</button>}
            {held && <>
              <button type="button" className="secondary" disabled={Boolean(busy) || request.walletRequestId === invalidated}
                onClick={() => void act("보류 요청 폐기 중", () => closeHeldRequest("WALLET_CONTEXT_UNVERIFIED"))}>기존 요청 폐기</button>
              <button type="button" className="secondary" disabled={Boolean(busy) || request.walletRequestId === invalidated}
                onClick={() => void act("Devnet 확인 해제 중", () => closeHeldRequest("DEVNET_ATTESTATION_WITHDRAWN"))}>Devnet을 벗어났습니다</button>
            </>}
            {runIdRef.current && <button type="button" className="secondary"
              disabled={walletPending && longWait ? checkingPending : Boolean(busy) || checkingPending || Boolean(signedOutbox && !accountReady)}
              onClick={() => void (walletPending && longWait ? reconcileDuringWalletWait() : act("기존 거래 확인 중", reconcile))}>
              {signedOutbox ? "같은 제출 요청 재시도" : outbox ? "저장된 지갑 응답 다시 보고" : "기존 거래 확인"}
            </button>}
          </div>
          <p className="status-line" role="status">
            {walletPending
              ? notice || (checkingPending ? "기존 거래 확인 중" : longWait ? "Phantom 응답이 지연됩니다. 열린 창을 확인하거나 기존 거래 상태를 조회할 수 있습니다." : "Phantom에서 거래 승인을 기다리고 있습니다.")
              : notice || busy || (!loaded && "로컬 API 연결 확인 중")}
          </p>
        </section>
      </div>

      <RunResult run={run} held={Boolean(held)} recordHref={run ? `/records?runId=${encodeURIComponent(run.runId)}` : undefined} />
      {completionOpen && <CompletionDialog onClose={() => setCompletionOpen(false)} />}
    </main>
  );
}

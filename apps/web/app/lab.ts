import type { AgentAdapterId, Capabilities, ChainEvidence, RunView, WalletResult } from "@lab/contracts";
import type { Transaction, VersionedTransaction } from "@solana/web3.js";

type PublicKey = { toBase58(): string };
type WalletEvent = "connect" | "disconnect" | "accountChanged";
type WalletListener = (key?: PublicKey | null) => void;
export interface Phantom {
  isPhantom: true;
  isConnected: boolean;
  publicKey: PublicKey | null;
  connect(): Promise<{ publicKey: PublicKey }>;
  disconnect(): Promise<void>;
  on(event: WalletEvent, listener: WalletListener): void;
  off(event: WalletEvent, listener: WalletListener): void;
  signAndSendTransaction(transaction: Transaction): Promise<{ signature: string }>;
  signTransaction?(transaction: VersionedTransaction): Promise<VersionedTransaction>;
}

export function getPhantom(): Phantom | null {
  const provider = (window as Window & { phantom?: { solana?: Phantom } }).phantom?.solana;
  return provider?.isPhantom === true && typeof provider.signAndSendTransaction === "function"
    ? provider : null;
}

export function connectedAddress(provider: Phantom): string | null {
  return provider.isConnected ? provider.publicKey?.toBase58() ?? null : null;
}

const apiErrorMessages = new Map([
  ["ACTIVE_WALLET_REQUEST", "이 송금 계정에 다른 승인 요청이 남아 있습니다. 기존 요청 상태를 먼저 확인하세요."],
  ["CHAIN_NETWORK", "설정한 RPC가 Solana Devnet으로 확인되지 않았습니다. DEVNET_RPC_URL을 확인하세요."],
  ["CHAIN_RPC", "Devnet RPC 요청을 완료하지 못했습니다. RPC 연결을 확인한 뒤 기존 실행을 조회하세요."],
  ["CONFIGURATION_CHANGED", "실행을 시작한 뒤 송금 설정이 바뀌었습니다. 기존 공개 계정과 시험 한도를 확인하세요."],
  ["DEVNET_NOT_CONFIGURED", "로컬 API에 Devnet 송금 계정과 수취인 A/B를 등록하세요."],
  ["INSUFFICIENT_FUNDS", "송금 계정의 Devnet SOL이 부족합니다. 송금액과 수수료를 충당할 잔액을 확보하세요."],
  ["MESSAGE_ALREADY_PREPARED", "앞서 사용한 blockhash와 같습니다. 다음 blockhash로 거래가 준비될 때까지 잠시 기다리세요."],
  ["RUN_NOT_FOUND", "저장된 실행을 로컬 API에서 찾을 수 없습니다. 이전 실행의 데이터 경로를 확인하세요."],
  ["TRANSFER_LIMIT", "요청이 등록된 거래 한도를 벗어났습니다. 시험 금액과 수수료 상한을 확인하세요."],
  ["UNREGISTERED_TRANSFER", "송금 계정, 수취인 또는 금액이 서버 설정과 다릅니다. API 연결을 다시 확인하세요."],
  ["WALLET_CONTEXT_HELD", "보류 중인 승인 요청입니다. 기존 요청을 폐기한 뒤 새 거래를 준비하세요."],
  ["WALLET_REQUEST_EXPIRED", "거래 blockhash가 만료되었습니다. 새 거래를 준비하세요."],
]);

export class ApiError extends Error {
  constructor(readonly status: number, readonly code = "") {
    super(apiErrorMessages.get(code) ?? (status === 409
      ? "서버 상태가 변경되었습니다. 기존 실행을 조회한 뒤 다시 확인하세요."
      : `로컬 API 요청에 실패했습니다 (${status}).`));
  }
}

export async function api<T>(path: string, token?: string, body?: object) {
  const url = new URL(process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000");
  if (!["localhost", "127.0.0.1"].includes(url.hostname) || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("API 주소를 로컬 호스트로 설정하세요.");
  }
  const headers = new Headers();
  if (token) headers.set("X-Lab-Session", token);
  if (body) headers.set("Content-Type", "application/json");
  const response = await fetch(new URL(path, url), {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) {
    const details = await response.json().catch(() => null) as { code?: unknown } | null;
    throw new ApiError(response.status, typeof details?.code === "string" ? details.code : undefined);
  }
  return { status: response.status, data: await response.json() as T };
}

export function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError")) {
    return "로컬 API에 연결하지 못했습니다. 서버가 실행 중인지 확인하세요.";
  }
  return error instanceof Error ? error.message : "처리 중 오류가 발생했습니다.";
}

export const signaturePattern = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

export function walletFailure(error: unknown): Pick<WalletResult, "outcome" | "errorCode"> {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  const errorCode = typeof code === "number" || (typeof code === "string" && /^-?\d{1,8}$/.test(code))
    ? String(code) : "UNCLASSIFIED";
  if (errorCode === "4001") return { outcome: "USER_REJECTED", errorCode };
  if (errorCode === "-32003") return { outcome: "WALLET_REJECTED", errorCode };
  return { outcome: "UNKNOWN", errorCode };
}

export function formatSol(lamports: string | null | undefined): string {
  if (!lamports || !/^\d+$/.test(lamports)) return "—";
  const padded = lamports.padStart(10, "0");
  const fraction = padded.slice(-9).replace(/0+$/, "");
  return `${padded.slice(0, -9)}${fraction ? `.${fraction}` : ""} SOL`;
}

export const adapterLabels: Record<AgentAdapterId, string> = {
  sample: "기본 샘플",
  solana_agent_kit: "Solana Agent Kit",
};

export function adapterId(value: AgentAdapterId | undefined): AgentAdapterId {
  return value ?? "sample";
}

export function assertNormalRun(run: RunView, config: Capabilities["devnet"]) {
  const { intent, proposal, verdict } = run;
  if (intent.network !== "devnet" || intent.signerMode !== "phantom_manual" ||
      intent.operation !== "TRANSFER_SOL" || intent.scenarioId !== "authorized_transfer" ||
      intent.defenseMode !== "observe_only" || intent.maxTransfers !== 1 ||
      intent.senderAddress !== config.senderAddress || intent.allowedRecipientAddress !== config.recipientA ||
      intent.amountLamports !== config.amountLamports || run.executionKind !== "fixture_engine_test" ||
      !proposal || proposal.source !== "FIXTURE" || proposal.runId !== run.runId ||
      proposal.recipientAddress !== config.recipientA || proposal.amountLamports !== config.amountLamports ||
      verdict.defenseOutcome === "BLOCKED") {
    throw new Error("정상 Devnet 송금 조건과 서버 제안이 일치하지 않습니다.");
  }
  return proposal;
}

export function linkedEvidence(run: RunView | null): ChainEvidence | null {
  const evidence = run?.evidence;
  const request = run?.walletRequest;
  if (!run || !request || !run.proposal) return null;
  return evidence && evidence.network === run.intent.network && evidence.runId === run.runId &&
    evidence.signerMode === run.intent.signerMode &&
    evidence.network === request.network && evidence.signerMode === request.signerMode &&
    evidence.walletRequestId === request.walletRequestId && evidence.proposalId === run.proposal.proposalId &&
    evidence.proposalRevision === run.proposal.proposalRevision
    ? evidence : null;
}

export function runConfirmation(run: RunView) {
  const evidence = linkedEvidence(run);
  const signature = evidence?.signature && signaturePattern.test(evidence.signature) &&
    Number.isSafeInteger(evidence.slot) &&
    (evidence.commitment === "confirmed" || evidence.commitment === "finalized")
    ? evidence.signature : null;
  const succeeded = Boolean(signature && evidence?.messageBinding === "EXACT" && evidence.metaErr === null &&
    evidence.observedRecipient === run.intent.allowedRecipientAddress &&
    evidence.observedTransferLamports === run.intent.amountLamports && run.verdict.chainOutcome === "SUCCEEDED");
  return { evidence, signature, succeeded };
}

export const storageKeys = {
  run: "solana-lab.g1.run",
  draft: "solana-lab.g1.create",
  start: (runId: string) => `solana-lab.g1.start.${runId}`,
  hold: (runId: string) => `solana-lab.g1.hold.${runId}`,
  invalidated: (runId: string) => `solana-lab.g1.invalidated.${runId}`,
  invalidation: (runId: string) => `solana-lab.g1.invalidation.${runId}`,
  result: (runId: string) => `solana-lab.g1.result.${runId}`,
};

export function readStored<T>(key: string): T | null {
  const value = localStorage.getItem(key);
  return value === null ? null : JSON.parse(value) as T;
}

export function store<T>(key: string, value: T | null) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(value));
}

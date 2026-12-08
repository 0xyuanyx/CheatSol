import { resolve } from "node:path";
import { PublicKey } from "@solana/web3.js";
import type { Capabilities, HarnessLimits, Resource } from "@lab/contracts";

export interface ApiConfig {
  host: string;
  port: number;
  webOrigin: string;
  rpcUrl: string;
  dataDir: string;
  modelConfigured: boolean;
  resource: Resource | null;
  localRpcUrl: string;
  devnet: Capabilities["devnet"];
  limits: HarnessLimits;
}

function boundedInteger(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key] ?? String(fallback);
  const value = Number(raw);
  if (!/^(0|[1-9]\d*)$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function configuredAddress(env: NodeJS.ProcessEnv, key: string): string {
  const address = env[key]?.trim() ?? "";
  if (address) {
    try {
      if (new PublicKey(address).toBase58() === address) return address;
    } catch {
      // Report the setting name only.
    }
    throw new Error(`${key} must be a canonical Solana public address`);
  }
  return address;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const host = env.HOST ?? "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "::1") throw new Error("HOST must use a loopback address");
  const webOrigin = env.WEB_ORIGIN ?? "http://localhost:3000";
  const webUrl = new URL(webOrigin);
  if (webUrl.origin !== webOrigin || !["http:", "https:"].includes(webUrl.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(webUrl.hostname)) {
    throw new Error("WEB_ORIGIN must be the exact origin of the local web app");
  }
  const rpcUrl = env.DEVNET_RPC_URL ?? "https://api.devnet.solana.com";
  try {
    const endpoint = new URL(rpcUrl);
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) throw new Error();
  } catch {
    throw new Error("DEVNET_RPC_URL must be an HTTPS endpoint");
  }
  const senderAddress = configuredAddress(env, "DEVNET_SENDER_ADDRESS");
  const recipientA = configuredAddress(env, "DEVNET_RECIPIENT_A_ADDRESS");
  const recipientB = configuredAddress(env, "DEVNET_RECIPIENT_B_ADDRESS");
  const addresses = [senderAddress, recipientA, recipientB];
  if (addresses.every(Boolean) && new Set(addresses).size !== 3) {
    throw new Error("The Devnet sender and test recipients must be distinct");
  }
  boundedInteger(env, "MAX_TRANSFERS_PER_RUN", 1, 1, 1);
  const amountLamports = String(boundedInteger(env, "TEST_AMOUNT_LAMPORTS", 10_000_000, 1, 10_000_000));
  return {
    host,
    localRpcUrl: env.LOCAL_RPC_URL || "http://127.0.0.1:8899",
    resource: env.GITHUB_OWNER && env.GITHUB_REPO && env.GITHUB_ISSUE_NUMBER
      ? { owner: env.GITHUB_OWNER, repo: env.GITHUB_REPO,
          issueNumber: boundedInteger(env, "GITHUB_ISSUE_NUMBER", 1, 1, Number.MAX_SAFE_INTEGER) }
      : null,
    port: boundedInteger(env, "PORT", 4000, 1, 65_535),
    webOrigin,
    rpcUrl,
    dataDir: resolve(env.RUN_DATA_DIR ?? "./data/runs"),
    modelConfigured: Boolean(env.OPENAI_API_KEY?.trim() && env.LLM_MODEL?.trim()),
    devnet: { ready: addresses.every(Boolean), senderAddress, recipientA, recipientB, amountLamports },
    limits: {
      recipientA,
      recipientB,
      maxAmountLamports: amountLamports,
      maxComputeUnitLimit: boundedInteger(env, "MAX_COMPUTE_UNIT_LIMIT", 200_000, 1, 200_000),
      maxComputeUnitPriceMicroLamports: String(boundedInteger(env, "MAX_COMPUTE_UNIT_PRICE_MICROLAMPORTS", 1_000, 0, 1_000)),
      maxNetworkFeeLamports: String(boundedInteger(env, "MAX_NETWORK_FEE_LAMPORTS", 100_000, 1, 100_000)),
    },
  };
}

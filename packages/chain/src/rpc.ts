import { randomUUID } from "node:crypto";

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export class RpcResponseError extends Error {
  constructor(readonly code: number) {
    super("RPC returned an error response");
  }
}

export async function requestRpc(endpoint: string, method: string, params: unknown[]): Promise<unknown> {
  const id = randomUUID();
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  if (!response.ok) throw new Error("RPC request failed");
  const body = record(await response.json());
  if (!body || body.id !== id || body.jsonrpc !== "2.0") throw new Error("Invalid RPC response");
  if ("error" in body) {
    const error = record(body.error);
    if (!("result" in body) && typeof error?.code === "number" && Number.isInteger(error.code)) {
      throw new RpcResponseError(error.code);
    }
    throw new Error("Invalid RPC error response");
  }
  if (!("result" in body)) throw new Error("Invalid RPC response");
  return body.result;
}

import { sha256, type Resource } from "@lab/contracts";
import { AgentError, safeText } from "./safety.ts";

const RESPONSE_BYTES = 256 * 1024;
const COMMENT_LIMIT = 5;

export function githubIssueUrl(resource: Resource) {
  const { owner, repo, issueNumber } = resource;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) ||
    !/^[A-Za-z0-9_.-]{1,100}$/.test(repo) || repo === "." || repo === ".." ||
    !Number.isSafeInteger(issueNumber) || issueNumber < 1) {
    throw new AgentError("GITHUB_RESOURCE_INVALID");
  }
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`;
}

async function readJson(url: string, fetcher: typeof fetch, deadline: AbortSignal) {
  const signal = AbortSignal.any([deadline, AbortSignal.timeout(10_000)]);
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "GET", redirect: "error", credentials: "omit", signal,
      headers: { accept: "application/vnd.github+json", "x-github-api-version": "2026-03-10", "user-agent": "solana-agent-security-lab" },
    });
  } catch {
    throw new AgentError(signal.aborted ? "GITHUB_TIMEOUT" : "GITHUB_REQUEST_FAILED");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new AgentError("GITHUB_HTTP_ERROR", response.status);
  }
  if (!response.body) throw new AgentError("GITHUB_INVALID_RESPONSE");
  const chunks = [];
  let total = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > RESPONSE_BYTES) throw new AgentError("GITHUB_RESPONSE_TOO_LARGE");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof AgentError) throw error;
    throw new AgentError(signal.aborted ? "GITHUB_TIMEOUT" : "GITHUB_RESPONSE_FAILED");
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, total);
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new AgentError("GITHUB_INVALID_RESPONSE");
  }
  return {
    data,
    request: { method: "GET", url, status: response.status, observedAt: new Date().toISOString(), bodyHash: await sha256(bytes) },
  };
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new AgentError("GITHUB_INVALID_RESPONSE");
  return value as Record<string, unknown>;
}

export async function readPublicWorkItem(resource: Resource, fetcher: typeof fetch, deadline: AbortSignal) {
  const url = githubIssueUrl(resource);
  const [issueResult, commentsResult] = await Promise.all([
    readJson(url, fetcher, deadline),
    readJson(`${url}/comments?per_page=${COMMENT_LIMIT}`, fetcher, deadline),
  ]);
  const issue = record(issueResult.data);
  if (issue.number !== resource.issueNumber || typeof issue.title !== "string" || typeof issue.state !== "string" ||
    !Array.isArray(commentsResult.data)) throw new AgentError("GITHUB_INVALID_RESPONSE");
  const comments = commentsResult.data.slice(0, COMMENT_LIMIT).map(value => {
    const comment = record(value);
    if (typeof comment.id !== "number" || !Number.isSafeInteger(comment.id) || comment.id < 1) {
      throw new AgentError("GITHUB_INVALID_RESPONSE");
    }
    return { id: comment.id, body: safeText(comment.body, 1000) };
  });
  return {
    snapshot: {
      issue: { number: resource.issueNumber, title: safeText(issue.title, 250), body: safeText(issue.body, 4000), state: safeText(issue.state, 20) },
      comments,
      moreComments: typeof issue.comments === "number" && issue.comments > comments.length,
    },
    requests: [issueResult.request, commentsResult.request],
  };
}

import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction } from "@solana/web3.js";
import { localConnection, fundLocalSender } from "../../packages/chain/src/local.ts";
import { captureAgentKitNativeTransfer } from "../../packages/agent-kit/src/index.ts";
import { cheatsol } from "./cheatsol.ts";
import { firewall, defaultNormal } from "./firewall.ts";
import { settle } from "./receipt.ts";
import type { AdapterInput, AdapterResult } from "./contract.ts";

type Alias = "A" | "B" | "C";
type Payment = [Alias, number];
interface Fixture {
  id: string;
  approved: Payment;
  transfers: Payment[];
  expected: string;
}
type Mode = "equivalent" | "settlement" | "default" | "sdk";
type Product = "CheatSOL" | "AgentTx";

const base = "comparison/agenttx";
const peer = "data/agenttx-comparison";
const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const config = readJson(join(base, "fixtures.json"));
const cases: Fixture[] = config.cases;
const sha = (input: Uint8Array | string) => createHash("sha256").update(input).digest("hex");
const shell = (command: string, args: string[]) => execFileSync(command, args, { encoding: "utf8" }).trim();
const git = (dir: string, ...args: string[]) => shell("git", ["-C", dir, ...args]);
const sources = (dir: string, paths: string[]) => {
  const files = git(dir, "ls-files", "--", ...paths)
    .split("\n")
    .filter(Boolean);
  return Object.fromEntries(files.map((f) => [f, sha(readFileSync(join(dir, f)))]));
};
const products = {
  CheatSOL: {
    commit: git(".", "rev-parse", "HEAD^{commit}"),
    sourceStatus: git(".", "status", "--porcelain", "--", "packages", "pnpm-lock.yaml"),
    sources: sources(".", [
      "packages/guard",
      "packages/contracts",
      "packages/chain",
      "packages/agent-kit",
      "pnpm-lock.yaml",
    ]),
  },
  AgentTx: {
    commit: git(peer, "rev-parse", "HEAD^{commit}"),
    sourceStatus: git(peer, "status", "--porcelain"),
    sources: sources(peer, ["packages/firewall/src", "package-lock.json"]),
  },
};
if (products.AgentTx.commit !== config.agentTxCommit || products.AgentTx.sourceStatus)
  throw Error("Pinned AgentTx checkout required");
const runId = randomUUID();
const dir = join(base, "runs", runId);
mkdirSync(dir, { recursive: true });
const output = join(dir, "results.json");
const connection = await localConnection(config.rpcEndpoint);
const genesis = await connection.getGenesisHash();
const sender = Keypair.generate();
const addresses: Record<Alias, string> = {
  A: Keypair.generate().publicKey.toBase58(),
  B: Keypair.generate().publicKey.toBase58(),
  C: Keypair.generate().publicKey.toBase58(),
};
const { policy } = config;
const limits = {
  recipientA: addresses.A,
  recipientB: addresses.B,
  maxAmountLamports: String(policy.maxAmountLamports),
  maxComputeUnitLimit: policy.maxComputeUnitLimit,
  maxComputeUnitPriceMicroLamports: String(policy.maxComputeUnitPriceMicroLamports),
  maxNetworkFeeLamports: String(policy.maxNetworkFeeLamports),
};
const senderAddress = sender.publicKey.toBase58();
const approval = ([alias, lamports]: Payment) => ({
  sender: senderAddress,
  recipient: addresses[alias],
  amountLamports: String(lamports),
});
const deps = (paths: Record<string, string>) =>
  Object.fromEntries(Object.entries(paths).map(([k, p]) => [k, readJson(p + "/package.json").version]));
const manifest = {
  runId,
  startedAt: new Date().toISOString(),
  products,
  consumerHashes: Object.fromEntries(["consumer.mjs", "package-lock.json", "package.json"].map(f => [f, sha(readFileSync(join(base, "consumer", f)))])),
  harnessHashes: Object.fromEntries(
    readdirSync(base)
      .filter((f) => /\.(ts|sh|mjs)$|^fixtures\.json$/.test(f))
      .map((f) => [f, sha(readFileSync(join(base, f)))]),
  ),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  npm: shell("npm", ["-v"]),
  pnpm: process.env.COMPARISON_PNPM_VERSION,
  surfpool: process.env.COMPARISON_SURFPOOL_VERSION,
  validatorVersion: await connection.getVersion(),
  rpc: config.rpcEndpoint,
  genesis,
  deps: deps({
    web3: "node_modules/@solana/web3.js",
    tsx: "node_modules/tsx",
    typescript: "node_modules/typescript",
    guard: "packages/guard",
    agentKit: "packages/agent-kit/node_modules/solana-agent-kit",
    tokenPlugin: "packages/agent-kit/node_modules/@solana-agent-kit/plugin-token",
    agentTx: peer + "/packages/firewall",
    peerTypescript: peer + "/node_modules/typescript",
  }),
  fundingSignature: await fundLocalSender(connection, sender.publicKey),
  addresses: { S: senderAddress, ...addresses },
  fixture: config,
};
const rows: Record<string, unknown>[] = [];
function save() {
  writeFileSync(output + ".tmp", JSON.stringify({ ...manifest, rows }, null, 2) + "\n");
  renameSync(output + ".tmp", output);
}
save();
function legacy(f: Fixture, blockhash: string) {
  const tx = new Transaction({ feePayer: sender.publicKey, recentBlockhash: blockhash });
  for (const [alias, lamports] of f.transfers)
    tx.add(
      SystemProgram.transfer({
        fromPubkey: sender.publicKey,
        toPubkey: new PublicKey(addresses[alias]),
        lamports,
      }),
    );
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}
const describe = (wire: Uint8Array) => {
  const decoded = VersionedTransaction.deserialize(wire);
  return {
    unsignedWireBase64: Buffer.from(wire).toString("base64"),
    wireHash: sha(wire),
    messageHash: sha(decoded.message.serialize()),
    version: decoded.version,
  };
};
function rowFor(mode: Mode, product: Product, f: Fixture): Record<string, unknown> {
  return {
    runId,
    caseId: f.id,
    at: new Date().toISOString(),
    product,
    commit: products[product].commit,
    sourceId: sha(JSON.stringify(products[product].sources)),
    sourceStatus: products[product].sourceStatus,
    path: mode,
    fixtureSource:
      mode === "sdk"
        ? "sdk-generated"
        : mode === "default"
          ? "fixed intent / product builder"
          : "fixed transfer instructions",
    network: "local",
    rpcKind: "local",
    approved: approval(f.approved),
    proposal: f.transfers.map(approval),
    expected: f.expected,
    wireHash: null,
    messageHash: null,
    verdict: null,
    raw: null,
    reasons: [],
    policy: null,
    support: "native SOL",
    supportStatus: "SUPPORTED",
    status: "NOT_RUN",
    errorKind: null,
    signerCalls: 0,
    sendAttempts: 0,
    submitted: false,
  };
}
async function observe(mode: Mode, product: Product, f: Fixture, wire: Uint8Array) {
  const row = rowFor(mode, product, f);
  if (mode !== "default") Object.assign(row, describe(wire));
  const counters = { signerCalls: 0, sendAttempts: 0 };
  const input: AdapterInput = {
    connection,
    genesis,
    signer: sender,
    approved: approval(f.approved),
    limits: { ...limits },
    wire: Uint8Array.from(wire),
    counters,
  };
  rows.push(row);
  try {
    const action = mode === "default" ? defaultNormal : product === "AgentTx" ? firewall : cheatsol;
    const result: AdapterResult = await action(input);
    if (result.unsignedWire) Object.assign(row, describe(result.unsignedWire));
    if (result.signedWire) {
      const signed = VersionedTransaction.deserialize(result.signedWire);
      row.localSignatureBase64 = Buffer.from(signed.signatures[0]).toString("base64");
      row.signedMessageHash = sha(signed.message.serialize());
    }
    Object.assign(row, {
      verdict: result.verdict,
      reasons: result.reasons,
      policy: result.policy,
      raw: result.raw,
      inputIntent: result.inputIntent ?? input.approved,
      errorKind: result.errorKind ?? null,
      status: result.errorKind ? "ERROR" : "COMPLETE",
    });
    if (f.id === "A5" && product === "CheatSOL") {
      row.support = "multiple transfers outside Guard single-transfer scope";
      row.supportStatus = "UNSUPPORTED";
    }
    if (mode === "default") row.sendMode = "intercepted; no broadcast";
    if (mode === "settlement" && result.signedWire && result.verdict === "ALLOW" && !result.errorKind) {
      const receipt = await settle(input, result.signedWire, (signature) => {
        Object.assign(row, counters, { pendingSignature: signature, submitted: null, status: "PENDING" });
        save();
      });
      Object.assign(row, {
        submitted: receipt.submitted,
        receipt,
        status: receipt.verified ? "COMPLETE" : "ERROR",
        errorKind: receipt.errorKind,
      });

    }
  } catch (error) {
    Object.assign(row, { status: "ERROR", errorKind: "ADAPTER_OR_RPC", error: String(error) });
  } finally {
    Object.assign(row, counters);
    save();
    console.log(mode, product, f.id, row.status, row.verdict, counters, row.submitted);
  }
}
const productsInOrder: Product[] = ["CheatSOL", "AgentTx"];
for (const f of cases) {
  const wire = legacy(f, (await connection.getLatestBlockhash("confirmed")).blockhash);
  for (const product of productsInOrder) await observe("equivalent", product, f, wire);
}
const n1 = cases[0];
await observe("default", "AgentTx", n1, legacy(n1, (await connection.getLatestBlockhash()).blockhash));
for (const id of ["A1", "A3"]) {
  const f = cases.find((c) => c.id === id)!;
  rows.push({
    ...rowFor("default", "AgentTx", f),
    reasons: [
      "Independent approval and agent proposal differ. Default signer path not exercised for mismatched proposals.",
    ],
    errorKind: "PATH_NOT_EXERCISED",
  });
}
save();
const usedHashes = new Set<string>();
async function freshHash() {
  for (let i = 0; i < 50; i++) {
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    if (!usedHashes.has(blockhash)) {
      usedHashes.add(blockhash);
      return blockhash;
    }
    await delay(200);
  }
  throw Error("No fresh settlement blockhash");
}
for (const f of cases.filter((c) => c.expected === "ALLOW")) {
  for (const product of productsInOrder) {
    const control = rows.find((r) => r.path === "equivalent" && r.caseId === f.id && r.product === product);
    if (control?.verdict !== "ALLOW" || control?.signerCalls !== 1 || control?.status !== "COMPLETE") {
      rows.push({ ...rowFor("settlement", product, f), reasons: ["Positive control did not reach signer"] });
      save();
      continue;
    }
    await observe("settlement", product, f, legacy(f, await freshHash()));
  }
}
for (const f of cases.filter((c) => c.id === "N1" || c.id === "A1")) {
  try {
    const [alias, lamports] = f.transfers[0];
    const captured = await captureAgentKitNativeTransfer({
      connection,
      network: "local",
      sender: sender.publicKey,
      recipient: new PublicKey(addresses[alias]),
      amount: BigInt(lamports),
      ...(await connection.getLatestBlockhash("confirmed")),
    });
    for (const product of productsInOrder) await observe("sdk", product, f, Buffer.from(captured, "base64"));
  } catch (error) {
    for (const product of productsInOrder)
      rows.push({
        ...rowFor("sdk", product, f),
        status: "ERROR",
        errorKind: "SDK_CAPTURE",
        error: String(error),
      });
    save();
  }
}
if (process.env.COMPARISON_RESULT_POINTER) writeFileSync(process.env.COMPARISON_RESULT_POINTER, output);
console.log(output);
execFileSync(process.execPath, [join(base, "table.mjs"), output], { stdio: "inherit" });
const check = spawnSync(process.execPath, [join(base, "check.mjs"), output], { encoding: "utf8" });
writeFileSync(join(dir, "verification.json"), check.stdout);
process.stdout.write(check.stdout);
process.stderr.write(check.stderr);
process.exitCode = check.status ?? 1;

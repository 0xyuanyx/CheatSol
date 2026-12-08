import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "data/guard-dist");
const stage = await mkdtemp(path.join(tmpdir(), "cheatsol-guard-pack-"));
try {
  await mkdir(output, { recursive: true });
  await build({ entryPoints: [path.join(root, "packages/guard/src/sign.ts")], outfile: path.join(stage, "index.js"),
    bundle: true, format: "esm", platform: "neutral", external: ["buffer", "@solana/web3.js"], target: "es2022" });

  // Emit declarations from the implementation so integrators get the same API as the lab.
  const files = ["packages/guard/src/sign.ts", "packages/contracts/src/index.ts"].map(file => path.join(root, file));
  const program = ts.createProgram(files, { declaration: true, emitDeclarationOnly: true, skipLibCheck: true,
    strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, allowImportingTsExtensions: true });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => root, getCanonicalFileName: file => file, getNewLine: () => "\n" }));
  const outputs = [];
  program.emit(undefined, (file, text) => {
    const relative = path.relative(path.join(root, "packages"), file);
    if (!relative.startsWith("guard/src/") && !relative.startsWith("contracts/src/")) return;
    const name = relative.startsWith("contracts/") ? "contracts.d.ts" : path.basename(file);
    outputs.push(writeFile(path.join(stage, name), text.replaceAll('"@lab/contracts"', '"./contracts.js"')
      .replace(/from "(\.\/[^"]+)\.ts"/g, 'from "$1.js"')));
  });
  await Promise.all(outputs);
  const manifest = JSON.parse(await readFile(path.join(root, "packages/guard/package.json"), "utf8"));
  await writeFile(path.join(stage, "package.json"), JSON.stringify({ name: "@cheatsol/guard", version: manifest.version,
    description: "Pre-sign inspection for approved native SOL transfers on local validators and Devnet",
    type: "module", exports: { ".": { types: "./sign.d.ts", import: "./index.js" } },
    engines: { node: ">=24" }, dependencies: { buffer: manifest.dependencies.buffer },
    peerDependencies: { "@solana/web3.js": manifest.dependencies["@solana/web3.js"] } }, null, 2));
  const packed = spawnSync("npm", ["pack", "--ignore-scripts", "--pack-destination", output], { cwd: stage, stdio: "inherit" });
  if (packed.error || packed.status !== 0) throw new Error("npm pack failed");
} finally {
  await rm(stage, { recursive: true, force: true });
}

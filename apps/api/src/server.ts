import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";

try {
  const config = loadConfig();
  const app = buildApp({ config });
  const origin = await app.listen({ host: config.host, port: config.port });
  process.stdout.write(`Local G1 API listening on ${origin}\n`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => { void app.close(); });
  }
} catch {
  process.stderr.write("The local G1 API could not start. Check the API configuration and port.\n");
  process.exitCode = 1;
}

// Preloaded only by the acceptance child. All outbound traffic goes to its mock RPC.
import { readFileSync } from "node:fs";

const mock = new URL(process.env.G4_MOCK_RPC_URL);
const requested = new URL(process.env.DEVNET_RPC_URL);
if (mock.protocol !== "http:" || mock.hostname !== "127.0.0.1" ||
    requested.href !== "https://g4-wallet-rpc.invalid/") {
  throw new Error("Invalid isolated acceptance endpoints");
}
const fetchReal = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.href !== requested.href) throw new Error("Unexpected acceptance child fetch");
  return fetchReal(mock, options);
};

const wallClock = Date.now;
Date.now = () => wallClock() + Number(readFileSync(process.env.G4_MOCK_CLOCK_FILE, "utf8"));

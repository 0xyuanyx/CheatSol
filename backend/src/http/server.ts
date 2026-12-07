import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { HttpError, SessionStore } from "../service/sessions.js";

type Handler = (ctx: { params: Record<string, string>; body: any; store: SessionStore }) => unknown;

const routes: { method: string; pattern: RegExp; keys: string[]; handler: Handler }[] = [];

function route(method: string, path: string, handler: Handler) {
  const keys: string[] = [];
  const pattern = new RegExp(
    "^" + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "/?$",
  );
  routes.push({ method, pattern, keys, handler });
}

const num = (v: unknown, name: string) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, "bad_request", `${name} must be a number`);
  return n;
};

route("GET", "/health", () => ({ ok: true }));

route("POST", "/api/sessions", ({ body, store }) => store.create(body?.config ?? body ?? {}).state());
route("GET", "/api/sessions/:id", ({ params, store }) => store.get(params.id).state());
route("DELETE", "/api/sessions/:id", ({ params, store }) => (store.delete(params.id), { ok: true }));

route("POST", "/api/sessions/:id/payments", ({ params, body, store }) => {
  const s = store.get(params.id);
  const event = s.pay(body?.target, num(body?.amountSol, "amountSol"));
  return { event, automationAccess: s.access(), vaultLamports: s.drill.vaultLamports().toString() };
});

route("POST", "/api/sessions/:id/verify", ({ params, body, store }) =>
  store.get(params.id).verify(body?.amountSol === undefined ? 0.1 : num(body.amountSol, "amountSol")),
);

route("POST", "/api/sessions/:id/proposals", ({ params, body, store }) => {
  const s = store.get(params.id);
  return { event: s.propose(body?.actions, body?.proposer ?? "admin1"), state: s.state() };
});

route("POST", "/api/sessions/:id/proposals/:index/approve", ({ params, body, store }) => {
  const s = store.get(params.id);
  return { event: s.approve(num(params.index, "index"), body?.role), state: s.state() };
});

route("POST", "/api/sessions/:id/proposals/:index/execute", ({ params, body, store }) => {
  const s = store.get(params.id);
  return { event: s.execute(num(params.index, "index"), body?.role ?? "admin1"), state: s.state() };
});

route("POST", "/api/sessions/:id/respond", ({ params, body, store }) => {
  const s = store.get(params.id);
  return { ...s.respond(body?.actions), state: s.state() };
});

route("POST", "/api/sessions/:id/reset", ({ params, body, store }) => {
  const s = store.get(params.id);
  s.reset(body?.config);
  return s.state();
});

route("GET", "/api/sessions/:id/report", ({ params, store }) => store.get(params.id).report());
route("GET", "/api/sessions/:id/history", ({ params, store }) => store.get(params.id).history);
route("GET", "/api/sessions/:id/compare", ({ params, store }) => store.get(params.id).compare());

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) throw new HttpError(413, "too_large", "body too large");
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "bad_json", "invalid JSON body");
  }
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
}

export function createApp(store = new SessionStore(), corsOrigin = process.env.CORS_ORIGIN ?? "*") {
  return createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", corsOrigin);
    res.setHeader("access-control-allow-methods", "GET,POST,DELETE,OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
    if (req.method === "OPTIONS") return void res.writeHead(204).end();

    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.pattern.exec(url.pathname);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        const body = req.method === "POST" ? await readJson(req) : undefined;
        return send(res, 200, await r.handler({ params, body, store }));
      }
      throw new HttpError(404, "not_found", "route not found");
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: { code: e.code, message: e.message } });
      console.error(e);
      return send(res, 500, { error: { code: "internal", message: (e as Error).message } });
    }
  });
}

import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/http/server.js";

test("HTTP flow: create -> respond -> verify -> report", async () => {
  const app = createApp();
  await new Promise<void>((r) => app.listen(0, r));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };
  try {
    const c = await call("POST", "/api/sessions", { config: { recipientRestricted: true } });
    assert.equal(c.status, 200);
    const id = c.json.id;
    assert.equal(c.json.chain.vaultLamports, "10000000000");
    assert.equal(c.json.automationAccess.isMember, true);

    const p = await call("POST", `/api/sessions/${id}/proposals`, { actions: ["remove_member"] });
    const idx = p.json.event.proposalIndex;
    await call("POST", `/api/sessions/${id}/proposals/${idx}/approve`, { role: "admin1" });
    await call("POST", `/api/sessions/${id}/proposals/${idx}/approve`, { role: "admin2" });
    const ex = await call("POST", `/api/sessions/${id}/proposals/${idx}/execute`, { role: "admin1" });
    assert.equal(ex.json.event.tx.ok, true);

    const v1 = await call("POST", `/api/sessions/${id}/verify`, {});
    assert.equal(v1.json.blocked, false); // limit still usable to allowed recipient

    await call("POST", `/api/sessions/${id}/respond`, { actions: ["remove_spending_limit"] });
    const v2 = await call("POST", `/api/sessions/${id}/verify`, {});
    assert.equal(v2.json.contained, true);

    const rep = await call("GET", `/api/sessions/${id}/report`);
    assert.equal(rep.json.outcome, "contained");
    assert.ok(rep.json.findings.some((f: any) => f.code === "LIMIT_USED_AFTER_MEMBER_REMOVAL"));

    const bad = await call("POST", `/api/sessions/${id}/payments`, { target: "nowhere", amountSol: 1 });
    assert.equal(bad.status, 400);
    const missing = await call("GET", `/api/sessions/nope`);
    assert.equal(missing.status, 404);
  } finally {
    app.close();
  }
});

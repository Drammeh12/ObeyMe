// Security regressions from the penetration test of 28 November 2026. A hosted
// ObeyMe takes accounts from strangers, so: no address inside the server's own
// network may be used (SSRF), each account has limits, and the usual defences
// (two-step login, cross-site blocking, size limits) hold.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { startObeyMe, client } from "./helpers.ts";

let om: Awaited<ReturnType<typeof startObeyMe>>;
let inside: Server, port = 0;
before(async () => {
  inside = createServer((_q, r) => { r.writeHead(200, { "content-type": "application/json" }); r.end('{"data":[{"id":"INTERNAL-SECRET"}]}'); });
  await new Promise<void>((r) => inside.listen(0, "127.0.0.1", () => r()));
  port = (inside.address() as any).port;
  om = await startObeyMe({ OBEYME_HOSTED: "1", OBEYME_HOSTED_AGENTS: "2" });
});
after(() => { om?.stop(); inside?.close(); });

test("hosted accounts cannot reach the server's own network, and have limits", async () => {
  const c = client(om.base);
  assert.equal((await c.call("/api/setup", "POST", { email: "eve@evil.ng", name: "Eve", password: "Eve-Long-Password-123" })).status, 200);
  await c.twoStep();
  for (const url of [`http://127.0.0.1:${port}/v1`, `http://localhost:${port}/v1`, `http://[::1]:${port}/v1`, `http://2130706433:${port}/v1`, "http://10.0.0.5/v1", "http://192.168.1.1/v1", "http://172.16.0.1/v1", "http://100.64.0.1/v1", "http://169.254.169.254/latest", "http://[::ffff:127.0.0.1]/v1", "http://intranet/v1"]) {
    const r = await c.call("/api/providers", "POST", { name: "Inside", baseUrl: url, location: "on_premises", maxLevel: 4 });
    assert.equal(r.status, 400, `${url} must be refused`);
    assert.match(r.data.code, /blocked_url|bad_url/);
  }
  assert.equal((await c.call("/api/tools", "POST", { name: "inside", description: "x", url: `http://127.0.0.1:${port}/hook` })).status, 400);
  assert.equal((await c.call("/api/sso/config", "PUT", { issuer: `http://127.0.0.1:${port}`, clientId: "x", clientSecret: "y", label: "X", domains: ["evil.ng"] })).status, 400);

  // limits per hosted account
  const me = (await c.call("/api/me")).data.user;
  for (const name of ["One", "Two"]) assert.equal((await c.call("/api/agents", "POST", { name, ownerId: me.id, department: "x", purpose: "x", level: 1 })).status, 201);
  const third = await c.call("/api/agents", "POST", { name: "Three", ownerId: me.id, department: "x", purpose: "x", level: 1 });
  assert.equal(third.data.code, "hosted_limit");

  // the usual defences
  assert.equal((await c.call("/api/agents", "POST", { name: "Csrf" }, { origin: "https://evil.example" })).status, 403);
  const big = await fetch(om.base + "/api/agents", { method: "POST", headers: { "content-type": "application/json", cookie: c.cookie() }, body: JSON.stringify({ name: "x".repeat(2_000_000) }) });
  assert.equal(big.status, 413);
  const pw = client(om.base);
  const li = await pw.call("/api/login", "POST", { email: "eve@evil.ng", password: "Eve-Long-Password-123" });
  assert.equal(li.status, 401, "a password alone does not sign in when two-step login is on");
});

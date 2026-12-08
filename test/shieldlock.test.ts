// Lucent Shield's lock-out: after two warnings, Bash Cloud tells ObeyMe which session or
// agent key attacked it. ObeyMe switches that person off (signed out everywhere) or
// pauses that agent, and records a signed receipt. Only Bash Cloud, holding ObeyMe's
// own key, can send this.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startObeyMe, client, agentClient, upstream, ready, type Upstream } from "./helpers.ts";

const KEY = "s".repeat(64);
let om: Awaited<ReturnType<typeof startObeyMe>>, up: Upstream;
before(async () => { up = await upstream("model"); om = await startObeyMe({ BASHCLOUD_SHIELD_KEY: KEY }); });
after(async () => { om?.stop(); await up?.close(); });

const lockout = (headers: Record<string, string>, key = KEY) => fetch(om.base + "/.well-known/bash-cloud/lockout", { method: "POST", headers: { "content-type": "application/json", "x-bashcloud-shield-key": key, ...headers }, body: "{}" });

test("the shield's lock-out pauses the attacking agent and switches off the attacking account", async () => {
  const { owner, me } = await ready(om, up.url);
  const made = (await owner.call("/api/agents", "POST", { name: "Loan helper", ownerId: me.id, department: "Credit", purpose: "Tests", level: 1 })).data;
  const A = agentClient(om.base, made.key);
  assert.equal((await A("/v1/models")).status, 200);

  // Without ObeyMe's key, nothing happens and the address does not exist.
  assert.equal((await lockout({ authorization: `Bearer ${made.key}` }, "x".repeat(64))).status, 404);
  assert.equal((await A("/v1/models")).status, 200);

  // An agent's key was used in the attack: that agent is paused.
  const r1 = await lockout({ authorization: `Bearer ${made.key}` });
  assert.deepEqual((await r1.json()).what, ["agent"]);
  assert.notEqual((await A("/v1/models")).status, 200, "the agent is paused");
  const agents = (await owner.call("/api/agents")).data.agents;
  assert.equal(agents.find((a: any) => a.id === made.agent.id).status, "paused");

  // A signed-in person attacked: their account is switched off and every session ends.
  const r2 = await lockout({ cookie: owner.cookie() });
  assert.deepEqual((await r2.json()).what, ["account"]);
  assert.equal((await owner.call("/api/me")).status, 401, "signed out at once");
  const again = await client(om.base).call("/api/login", "POST", { email: "owner@kolabank.ng", password: "Owner-Long-Password-1", code: "000000" });
  assert.notEqual(again.status, 200, "cannot sign back in");
});

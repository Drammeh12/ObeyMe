// An installation outside Nigeria (Bash Cloud in Johannesburg today) may only
// carry Level 1 data, whatever its providers allow; a demonstration may carry
// any level but says so everywhere.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startObeyMe, upstream, ready, agentClient } from "./helpers.ts";

const cleanup: (() => void)[] = [];
after(() => cleanup.forEach((f) => f()));

test("on Bash Cloud (outside Nigeria), Level 3 data is refused and Level 3 agents cannot be registered", async () => {
  const local = await upstream("Local");
  const disk = mkdtempSync(join(tmpdir(), "bcdisk-"));
  const om = await startObeyMe({ BASHCLOUD_DISK_PATH: disk, OBEYME_ALLOW_PRIVATE_URLS: "1" });
  cleanup.push(() => { om.stop(); local.close(); rmSync(disk, { recursive: true, force: true }); });
  const { owner, me } = await ready(om, local.url);
  const state = (await owner.call("/api/state")).data.installation;
  assert.deepEqual([state.location, state.maxLevel, state.place], ["outside", 1, "Bash Cloud, Johannesburg, South Africa"]);
  assert.equal((await owner.call("/api/agents", "POST", { name: "Records", ownerId: me.id, level: 3 })).data.code, "installation_level");
  const ag = (await owner.call("/api/agents", "POST", { name: "Helper", ownerId: me.id, level: 1 })).data;
  const A = agentClient(om.base, ag.key);
  assert.equal((await A("/v1/chat/completions", "POST", { model: "assistant", messages: [{ role: "user", content: "Summarise our policy" }] })).status, 200);
  const before = local.received.length;
  const r = await A("/v1/chat/completions", "POST", { model: "assistant", messages: [{ role: "user", content: "Customer BVN 22123456789" }] });
  assert.equal(r.status, 403);
  assert.equal(r.data.error.code, "installation_not_allowed");
  assert.match(r.data.error.message, /Johannesburg/);
  assert.equal(local.received.length, before, "not forwarded, even to a provider that could take it");
  const receipt = (await owner.call(`/api/receipts/${r.receipt}`)).data.receipt.body;
  assert.equal(receipt.policy, "installation-location");
  assert.equal(receipt.installation.location, "outside");
});

test("a demonstration may carry every level, and every receipt says it is a demonstration", async () => {
  const local = await upstream("Local");
  const om = await startObeyMe({ OBEYME_LOCATION: "outside", OBEYME_DEMO: "1" });
  cleanup.push(() => { om.stop(); local.close(); });
  const { owner, me } = await ready(om, local.url);
  assert.equal((await owner.call("/api/state")).data.installation.demo, true);
  const ag = (await owner.call("/api/agents", "POST", { name: "Records", ownerId: me.id, level: 3 })).data;
  const r = await agentClient(om.base, ag.key)("/v1/chat/completions", "POST", { model: "assistant", messages: [{ role: "user", content: "BVN 22123456789" }] });
  assert.equal(r.status, 200);
  assert.equal((await owner.call(`/api/receipts/${r.receipt}`)).data.receipt.body.installation.demo, true);
});

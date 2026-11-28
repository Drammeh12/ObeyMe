// The Bash Lucent Console: one administrator (the email set on the server, plus
// the one-time setup code from its log), then registration is closed for good.
// It issues licence keys, sees only the basic facts each ObeyMe sends, and can
// suspend (after notice) and reinstate. A suspended ObeyMe refuses AI but keeps
// every record readable.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeFor, stepAt } from "../src/totp.ts";
import { ROOT, startObeyMe, client, upstream, agentClient, ready } from "./helpers.ts";

const ADMIN = "boss@bashlucent.com";
let proc: ChildProcess, dir: string, base: string, setup = "";
let om: Awaited<ReturnType<typeof startObeyMe>> | null = null;
let model: Awaited<ReturnType<typeof upstream>>;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "console-"));
  const port = 20000 + Math.floor(Math.random() * 30000);
  base = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", join(ROOT, "console/server.ts")], { env: { ...process.env, PORT: String(port), CONSOLE_DATA_DIR: dir, CONSOLE_ADMIN_EMAIL: ADMIN }, stdio: ["ignore", "pipe", "inherit"] });
  proc.stdout!.on("data", (b) => { const m = String(b).match(/setup code: ([A-Z2-9]{12})/); if (m) setup = m[1]; });
  for (let i = 0; i < 100 && !setup; i++) await new Promise((r) => setTimeout(r, 100));
  model = await upstream("local");
});
after(async () => { proc?.kill(); om?.stop(); await model?.close(); rmSync(dir, { recursive: true, force: true }); });

test("only the set email registers, once; licences suspend and reinstate an ObeyMe", async () => {
  assert.match(setup, /^[A-Z2-9]{12}$/, "the setup code is in the log");
  const boss = client(base);
  assert.equal((await boss.call("/api/state")).data.registered, false);
  const reg = { email: ADMIN, code: setup, password: "Boss-Long-Password-1" };
  assert.equal((await client(base).call("/api/register", "POST", { ...reg, email: "someone@else.com" })).data.code, "not_allowed", "another email cannot register");
  assert.equal((await client(base).call("/api/register", "POST", { ...reg, code: "AAAAAAAAAAAA" })).data.code, "not_allowed", "the setup code is needed");
  assert.equal((await boss.call("/api/register", "POST", { ...reg, email: "BOSS@bashlucent.com" })).status, 200);
  assert.equal((await client(base).call("/api/register", "POST", reg)).data.code, "closed", "registration is closed for good");

  // two-step login is required before anything else
  assert.equal((await boss.call("/api/orgs")).data.code, "two_step_required");
  const s = (await boss.call("/api/2fa/start", "POST", {})).data;
  assert.match(s.uri, /issuer=Bash%20Lucent%20Console/);
  assert.equal((await boss.call("/api/2fa/confirm", "POST", { code: codeFor(s.secret, stepAt()) })).status, 200);
  assert.equal((await client(base).call("/api/login", "POST", { email: ADMIN, password: reg.password })).data.code, "code_needed");
  assert.equal((await client(base).call("/api/login", "POST", { email: ADMIN, password: "wrong-password-123" })).data.code, "bad_login");
  assert.equal((await client(base).call("/api/orgs")).status, 401, "signed out sees nothing");

  // add an organisation; the key is shown once
  const added = (await boss.call("/api/orgs", "POST", { name: "Kola Bank", contact: "it@kolabank.ng" })).data;
  const key: string = added.licenceKey;
  assert.match(key, /^BLC(-[A-HJ-NP-Z2-9]{5}){6}$/);
  assert.ok(!JSON.stringify((await boss.call("/api/orgs")).data).includes(key), "the key is never shown again");
  const checkin = (k: string, body: unknown) => fetch(`${base}/api/v1/checkin`, { method: "POST", headers: { authorization: `Bearer ${k}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await checkin("BLC-WRONG", {})).status, 401);

  // an ObeyMe linked with that key
  om = await startObeyMe({ OBEYME_LICENCE_URL: base, OBEYME_LICENCE_KEY: key, OBEYME_LOCATION: "nigeria" });
  const { owner, me } = await ready(om, model.url, "nigeria");
  const agent = (await owner.call("/api/agents", "POST", { name: "Helper", ownerId: me.id, department: "Ops", purpose: "Tests", level: 1 })).data;
  const A = agentClient(om.base, agent.key);
  const ask = () => A("/v1/chat/completions", "POST", { model: "assistant", messages: [{ role: "user", content: "Hello" }] });
  assert.equal((await ask()).status, 200);
  assert.equal((await owner.call("/api/licence/check", "POST", {})).data.licence.state.status, "active");

  // the console sees counts only
  const org = (await boss.call("/api/orgs")).data.orgs[0];
  assert.equal(org.facts.company, null, "no company name set in this ObeyMe");
  assert.equal(org.facts.location, "nigeria");
  assert.equal(org.facts.people, 1);
  assert.equal(org.facts.activeAgents, 1);
  assert.equal(org.facts.requestsToday, 1);
  assert.deepEqual(Object.keys(org.facts).sort(), ["activeAgents", "company", "demo", "location", "people", "requestsToday", "version"]);
  assert.ok(!JSON.stringify(model.received).includes("bashlucent"), "nothing about the console reaches the model");

  // suspend with notice: nothing changes until the time comes
  assert.equal((await boss.call(`/api/orgs/${org.id}/suspend`, "POST", { reason: "" })).data.code, "no_reason");
  await boss.call(`/api/orgs/${org.id}/suspend`, "POST", { reason: "Unpaid invoice", graceHours: 72 });
  let lic = (await owner.call("/api/licence/check", "POST", {})).data.licence;
  assert.equal(lic.state.status, "suspended");
  assert.equal(lic.suspended, false, "still working during the notice");
  assert.equal((await ask()).status, 200);

  // suspend straight away: AI refused, records still readable
  await boss.call(`/api/orgs/${org.id}/suspend`, "POST", { reason: "Unpaid invoice", graceHours: 0 });
  lic = (await owner.call("/api/licence/check", "POST", {})).data.licence;
  assert.equal(lic.suspended, true);
  const refused = await ask();
  assert.equal(refused.status, 423);
  assert.equal(refused.data.error.code, "licence_suspended");
  assert.equal((await owner.call("/api/overview")).status, 200, "people still sign in and see everything");
  assert.equal((await owner.call("/api/receipts")).status, 200, "receipts stay readable");

  // reinstate
  await boss.call(`/api/orgs/${org.id}/reinstate`, "POST", {});
  assert.equal((await owner.call("/api/licence/check", "POST", {})).data.licence.suspended, false);
  assert.equal((await ask()).status, 200);

  // a new key: the old one stops working
  const fresh = (await boss.call(`/api/orgs/${org.id}/key`, "POST", {})).data.licenceKey;
  assert.notEqual(fresh, key);
  assert.equal((await checkin(key, {})).status, 401);
  assert.equal((await checkin(fresh, {})).status, 200);
  const events = (await boss.call("/api/orgs")).data.events.map((e: any) => e.text).join("\n");
  assert.match(events, /Suspended Kola Bank/);
  assert.match(events, /Reinstated Kola Bank/);
});

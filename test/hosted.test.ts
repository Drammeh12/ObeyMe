// A hosted ObeyMe (OBEYME_HOSTED=1): anyone creates a company account, each
// company lives in its own space (database, keys, backups), and sign-in,
// invitations, company keys and agent keys all find the right company. The data
// from before hosting was switched on stays reachable as the company "main".
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startObeyMe, client, upstream, agentClient } from "./helpers.ts";

const D = mkdtempSync(join(tmpdir(), "obeyme-hosted-"));
let om: Awaited<ReturnType<typeof startObeyMe>> | null = null;
let model: Awaited<ReturnType<typeof upstream>>;
before(async () => { model = await upstream("local"); });
after(async () => { om?.proc.kill(); await model?.close(); rmSync(D, { recursive: true, force: true }); });

const hosted = () => startObeyMe({ OBEYME_DATA_DIR: D, OBEYME_HOSTED: "1", OBEYME_ALLOW_PRIVATE_URLS: "1" });
const signUp = (c: ReturnType<typeof client>, company: string, email: string, name: string) =>
  c.call("/api/setup", "POST", { company, companyEmail: email.replace(/^[^@]+/, "info"), email, name, password: `${name}-Long-Password-1` });

test("hosted: open sign-up, one space per company, and everything finds its company", async () => {
  // ---- an installation from before: one owner, no company ----
  const old = await startObeyMe({ OBEYME_DATA_DIR: D });
  const legacy = client(old.base);
  assert.equal((await legacy.call("/api/setup", "POST", { code: "setup-code-for-tests", email: "first@old.ng", name: "First", password: "First-Long-Password-1" })).status, 200);
  await legacy.twoStep();
  old.proc.kill();
  await new Promise((r) => setTimeout(r, 300));

  // ---- switched to hosted ----
  om = await hosted();
  const visitor = (await client(om.base).call("/api/state")).data;
  assert.equal(visitor.hosted, true);
  assert.equal(visitor.setup, false, "a visitor sees sign in, not the installation setup");
  assert.equal(visitor.company, null);

  // ---- anyone can create a company account, no installation code ----
  const saleem = client(om.base);
  const s1 = await signUp(saleem, "Bash Lucent", "saleem@bashcloud.io", "Saleem");
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  assert.equal(s1.data.companyKeys.length, 2);
  assert.match(saleem.cookie(), /om_space=sp_[0-9a-f]{16}/);
  const blKeys: string[] = s1.data.companyKeys;
  await saleem.twoStep();
  assert.equal((await saleem.call("/api/state")).data.company.name, "Bash Lucent");
  assert.equal((await signUp(client(om.base), "Copy Co", "saleem@bashcloud.io", "Again")).data.code, "exists", "one account per email");
  assert.equal((await signUp(client(om.base), "Copy Co", "first@old.ng", "Again")).data.code, "exists", "including the company from before");
  
  // ---- the simple way: an account first, then the company once inside ----
  const ngozi = client(om.base);
  const plain = await ngozi.call("/api/setup", "POST", { email: "ngozi@farmco.ng", name: "Ngozi", password: "Ngozi-Long-Password-1" });
  assert.equal(plain.status, 200, JSON.stringify(plain.data));
  assert.deepEqual(plain.data.companyKeys, [], "no keys until there is a company");
  await ngozi.twoStep();
  assert.equal((await ngozi.call("/api/state")).data.company, null);
  const added = await ngozi.call("/api/company", "PUT", { name: "FarmCo", email: "info@farmco.ng" });
  assert.equal(added.data.companyKeys.length, 2, "the company comes with its two keys");
  assert.equal((await ngozi.call("/api/state")).data.company.name, "FarmCo");

  const amaka = client(om.base);
  assert.equal((await signUp(amaka, "Kola Bank", "amaka@kolabank.ng", "Amaka")).status, 200);
  await amaka.twoStep();
  assert.equal(readdirSync(join(D, "spaces")).length, 3, "a folder per company");
  for (const sp of readdirSync(join(D, "spaces"))) assert.ok(existsSync(join(D, "spaces", sp, "obeyme.db")) && existsSync(join(D, "spaces", sp, "master.key")), "own database and own key");

  // ---- each company sees only itself ----
  const names = async (c: ReturnType<typeof client>) => (await c.call("/api/members")).data.members.map((m: any) => m.email);
  assert.deepEqual(await names(saleem), ["saleem@bashcloud.io"]);
  assert.deepEqual(await names(amaka), ["amaka@kolabank.ng"]);
  const blSpace = /om_space=(sp_[0-9a-f]{16})/.exec(saleem.cookie())![1];
  const sneaky = client(om.base);
  sneaky.setCookie("om_session", /om_session=([^;]+)/.exec(amaka.cookie())![1]);
  sneaky.setCookie("om_space", blSpace);
  assert.equal((await sneaky.call("/api/members")).status, 401, "a session works only in its own company");

  // ---- agents: each key reaches only its own company ----
  const mkAgent = async (c: ReturnType<typeof client>, name: string) => {
    const p = (await c.call("/api/providers", "POST", { name: "Local", baseUrl: model.url, location: "on_premises", maxLevel: 4 })).data.provider;
    await c.call("/api/models", "POST", { alias: "assistant", providerId: p.id, upstream: "m", priority: 1 });
    const me = (await c.call("/api/me")).data.user;
    return (await c.call("/api/agents", "POST", { name, ownerId: me.id, department: "Ops", purpose: "Tests", level: 1 })).data;
  };
  const blAgent = await mkAgent(saleem, "BL Helper"), kolaAgent = await mkAgent(amaka, "Kola Helper");
  const ask = (key: string) => agentClient(om!.base, key)("/v1/chat/completions", "POST", { model: "assistant", messages: [{ role: "user", content: "Hello" }] });
  assert.equal((await ask(blAgent.key)).status, 200);
  assert.equal((await ask(kolaAgent.key)).status, 200);
  assert.equal((await ask("om_agent_" + "x".repeat(43))).status, 401);
  const agentsIn = async (c: ReturnType<typeof client>) => (await c.call("/api/agents")).data.agents.map((a: any) => a.name);
  assert.deepEqual(await agentsIn(saleem), ["BL Helper"]);
  assert.deepEqual(await agentsIn(amaka), ["Kola Helper"]);

  // ---- sign-in finds the company from the email ----
  const again = client(om.base);
  const li = await again.call("/api/login", "POST", { email: "SALEEM@bashcloud.io", password: "Saleem-Long-Password-1", code: "000000" });
  assert.ok(li.status === 401 && li.data.code === "bad_code" || li.status === 200, JSON.stringify(li.data));
  assert.equal((await client(om.base).call("/api/login", "POST", { email: "nobody@nowhere.ng", password: "Whatever-Password-1" })).data.code, "bad_login");
  assert.equal((await client(om.base).call("/api/login", "POST", { email: "first@old.ng", password: "wrong-password-xx" })).data.code, "bad_login", "the company from before is still there");

  // ---- invitations and company keys find their company too ----
  const inv = (await amaka.call("/api/members/invite", "POST", { email: "tolu@kolabank.ng", name: "Tolu", role: "viewer" })).data;
  const tolu = client(om.base);
  const joined = await tolu.call("/api/invite/accept", "POST", { email: "tolu@kolabank.ng", code: inv.code, name: "Tolu", password: "Tolu-Long-Password-12" });
  assert.equal(joined.status, 200, JSON.stringify(joined.data));
  assert.equal((await tolu.call("/api/state")).data.company.name, "Kola Bank");
  assert.equal((await saleem.call("/api/members/invite", "POST", { email: "amaka@kolabank.ng", name: "Amaka", role: "viewer" })).data.code, "exists", "an email belongs to one company");
  const req = await client(om.base).call("/api/join", "POST", { email: "dev@bashcloud.io", name: "Dev", password: "Dev-Long-Password-12", key: blKeys[0] });
  assert.equal(req.status, 201, JSON.stringify(req.data));
  assert.equal((await saleem.call("/api/me")).data.joinRequests, 1, "the request reached Bash Lucent");
  assert.equal((await amaka.call("/api/me")).data.joinRequests, 0);
  assert.equal((await client(om.base).call("/api/join", "POST", { email: "dev2@bashcloud.io", name: "Dev", password: "Dev-Long-Password-12", key: "OBEY-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE" })).data.code, "bad_key");

  // ---- after a restart everything is still found ----
  om.proc.kill();
  await new Promise((r) => setTimeout(r, 300));
  om = await hosted();
  assert.equal((await ask(kolaAgent.key)).status, 200, "agent keys are found after a restart");
  const back = await client(om.base).call("/api/login", "POST", { email: "tolu@kolabank.ng", password: "Tolu-Long-Password-12" });
  assert.equal(back.status, 200, JSON.stringify(back.data));
});

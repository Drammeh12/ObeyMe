// Passkeys in ObeyMe: a fingerprint, face or device PIN, alone or after the password,
// and in hosted mode a passkey finds its own company.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { startObeyMe, client } from "./helpers.ts";
import { SoftPasskey } from "./softauth.ts";

const running: { stop: () => void }[] = [];
after(() => running.forEach((x) => x.stop()));

test("passkeys: secure the first sign-in, sign in alone or after the password, refuse fakes", async () => {
  const om = await startObeyMe({ OBEYME_HOSTED: "1" }); running.push(om);
  const owner = client(om.base);
  const s = await owner.call("/api/setup", "POST", { company: "Kola Bank", companyEmail: "info@kola.ng", email: "ada@kola.ng", name: "Ada", password: "Ada-Long-Password-1" });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal((await owner.call("/api/agents")).data.code, "two_step_required");
  const phone = new SoftPasskey();
  const o = await owner.call("/api/passkeys/options", "POST", {});
  assert.equal(o.status, 200, JSON.stringify(o.data));
  const add = await owner.call("/api/passkeys", "POST", { credential: phone.create(o.data.options, om.base), name: "Ada's phone" });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  assert.notEqual((await owner.call("/api/agents")).data?.code, "two_step_required", "a passkey counts as two-step login");
  assert.equal((await owner.call("/api/passkeys/options", "POST", { password: "nope" })).status, 400, "adding another needs the password");

  // Alone: the passkey finds the company and the person.
  const b = client(om.base);
  const lo = await b.call("/api/login/passkey/options", "POST", {});
  const li = await b.call("/api/login/passkey", "POST", { credential: phone.get(lo.data.options, om.base) });
  assert.equal(li.status, 200, JSON.stringify(li.data));
  assert.equal(li.data.user.email, "ada@kola.ng");
  assert.equal((await b.call("/api/state")).data.twoStepNeeded, false);

  // Password first: the passkey is the second step.
  const c = client(om.base);
  const pw = await c.call("/api/login", "POST", { email: "ada@kola.ng", password: "Ada-Long-Password-1" });
  assert.equal(pw.data.code, "passkey_needed");
  const lo2 = await c.call("/api/login/passkey/options", "POST", {});
  const fin = await c.call("/api/login", "POST", { email: "ada@kola.ng", password: "Ada-Long-Password-1", credential: phone.get(lo2.data.options, om.base) });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));

  // Someone else's passkey cannot finish Ada's sign-in.
  const bola = client(om.base);
  await bola.call("/api/setup", "POST", { company: "Bola Ltd", companyEmail: "info@bola.ng", email: "bola@bola.ng", name: "Bola", password: "Bola-Long-Password-1" });
  const bk = new SoftPasskey("ed25519");
  const bo = await bola.call("/api/passkeys/options", "POST", {});
  assert.equal((await bola.call("/api/passkeys", "POST", { credential: bk.create(bo.data.options, om.base) })).status, 200);
  const lo3 = await c.call("/api/login/passkey/options", "POST", {});
  assert.equal((await c.call("/api/login", "POST", { email: "ada@kola.ng", password: "Ada-Long-Password-1", credential: bk.get(lo3.data.options, om.base) })).data.code, "bad_passkey");
  // Bola's passkey signs Bola in, in Bola's own company.
  const lo4 = await c.call("/api/login/passkey/options", "POST", {});
  assert.equal((await c.call("/api/login/passkey", "POST", { credential: bk.get(lo4.data.options, om.base) })).data.user.email, "bola@bola.ng");

  // A fake login page cannot use Ada's passkey.
  const lo5 = await b.call("/api/login/passkey/options", "POST", {});
  assert.match((await b.call("/api/login/passkey", "POST", { credential: phone.get(lo5.data.options, "https://obeyme-login.ng") })).data.error, /different website/);

  // Removed: it no longer signs in.
  const id = add.data.passkeys[0].id;
  assert.equal((await owner.call(`/api/passkeys/${id}`, "DELETE")).data.passkeys.length, 0);
  const lo6 = await b.call("/api/login/passkey/options", "POST", {});
  assert.equal((await b.call("/api/login/passkey", "POST", { credential: phone.get(lo6.data.options, om.base) })).status, 401);
});

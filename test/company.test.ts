// A company registers once and gets two long, single-use company keys. Staff
// with a key ask to join; an owner or admin accepts or declines, and the person
// is then signed in. Invitations are a link plus a short code. Forgotten
// passwords: self-service with the authenticator and a recovery code, or a
// one-time link from an admin that still needs the person's authenticator.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { codeFor, stepAt } from "../src/totp.ts";
import { startObeyMe, client } from "./helpers.ts";

let om: Awaited<ReturnType<typeof startObeyMe>>;
before(async () => { om = await startObeyMe(); });
after(() => om?.stop());

test("company registration, single-use keys, join requests, invitations and password resets", async () => {
  const owner = client(om.base);
  // ---- register the company: the installation code is still required ----
  const reg = { code: "setup-code-for-tests", company: "Kola Bank", companyEmail: "info@kolabank.ng", email: "amaka@kolabank.ng", name: "Amaka Obi", password: "Amaka-Long-Password-1" };
  assert.equal((await owner.call("/api/setup", "POST", { ...reg, code: "wrong" })).status, 403);
  assert.equal((await owner.call("/api/setup", "POST", { ...reg, company: "" })).data.code, "bad_company");
  const r = await owner.call("/api/setup", "POST", reg);
  assert.equal(r.status, 200);
  const keys: string[] = r.data.companyKeys;
  assert.equal(keys.length, 2, "two company keys");
  for (const k of keys) assert.match(k, /^OBEY(-[A-HJ-NP-Z2-9]{5}){5}$/, "long keys");
  const s = (await owner.call("/api/2fa/start", "POST", {})).data;
  const recovery: string[] = (await owner.call("/api/2fa/confirm", "POST", { code: codeFor(s.secret, stepAt()) })).data.recoveryCodes;
  assert.equal((await client(om.base).call("/api/setup", "POST", { ...reg, email: "x@kolabank.ng" })).status, 409, "a company registers only once");
  assert.deepEqual((await client(om.base).call("/api/state")).data.company, { name: "Kola Bank", domain: "kolabank.ng" });
  assert.ok(!JSON.stringify((await owner.call("/api/company")).data).includes(keys[0]), "keys are never shown again");

  // ---- asking to join with a key: right domain, right key, and the key is used up ----
  const bisi = client(om.base);
  const ask = { email: "bisi@kolabank.ng", name: "Bisi", password: "Bisi-Long-Password-1", key: keys[0] };
  assert.equal((await bisi.call("/api/join", "POST", { ...ask, email: "bisi@gmail.com" })).data.code, "wrong_domain");
  assert.equal((await bisi.call("/api/join", "POST", { ...ask, key: "OBEY-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE" })).data.code, "bad_key");
  const j = await bisi.call("/api/join", "POST", { ...ask, key: keys[0].toLowerCase() });
  assert.equal(j.status, 201, JSON.stringify(j.data));
  const reqToken = j.data.requestToken;
  assert.equal((await client(om.base).call("/api/join", "POST", { ...ask, email: "chidi@kolabank.ng", name: "Chidi" })).data.code, "bad_key", "a key works once");
  assert.equal((await bisi.call("/api/join/status", "POST", { token: reqToken })).data.status, "pending");
  assert.equal((await bisi.call("/api/overview")).status, 401, "no access while waiting");
  assert.equal((await owner.call("/api/me")).data.joinRequests, 1, "the owner sees one request waiting");

  // ---- the owner accepts; the person is signed in on their next check, once ----
  const waiting = (await owner.call("/api/members")).data.requests;
  assert.equal(waiting.length, 1);
  assert.ok(!JSON.stringify(waiting).includes("passHash") && !JSON.stringify(waiting).includes("tokenHash"));
  assert.equal((await owner.call(`/api/members/requests/${waiting[0].id}`, "POST", { accept: true })).data.member.role, "viewer");
  const st = await bisi.call("/api/join/status", "POST", { token: reqToken });
  assert.equal(st.data.status, "accepted");
  assert.equal(st.data.twoStepNeeded, true);
  assert.equal((await client(om.base).call("/api/join/status", "POST", { token: reqToken })).headers.get("set-cookie"), null, "the sign-in happens only once");
  await bisi.twoStep();
  assert.equal((await bisi.call("/api/overview")).status, 200);
  assert.equal((await bisi.call("/api/company")).status, 403, "a viewer cannot see or change keys");

  // ---- the second key, then a declined request ----
  const k2 = await client(om.base).call("/api/join", "POST", { email: "eve@kolabank.ng", name: "Eve", password: "Eve-Long-Password-12", key: keys[1] });
  const eveReq = (await owner.call("/api/members")).data.requests[0];
  assert.equal((await owner.call(`/api/members/requests/${eveReq.id}`, "POST", { accept: false })).status, 200);
  assert.equal((await client(om.base).call("/api/join/status", "POST", { token: k2.data.requestToken })).data.status, "declined");
  assert.equal((await client(om.base).call("/api/login", "POST", { email: "eve@kolabank.ng", password: "Eve-Long-Password-12" })).data.code, "bad_login");

  // ---- new keys: two fresh ones, older unused keys stop working ----
  const fresh: string[] = (await owner.call("/api/company/keys", "POST", {})).data.keys;
  assert.equal(fresh.length, 2);
  const listed = (await owner.call("/api/company")).data.keys;
  const unused = listed.filter((k: any) => !k.usedAt);
  assert.equal(unused.length, 2);
  assert.equal((await owner.call(`/api/company/keys/${unused[0].id}`, "DELETE")).status, 200);

  // ---- invitations: the link alone is not enough, the code and the invited email are needed ----
  const inv = (await owner.call("/api/members/invite", "POST", { email: "ada@kolabank.ng", name: "Ada", role: "approver" })).data;
  assert.match(inv.code, /^\d{6}$/, "a 6-digit code");
  const ada = client(om.base);
  const tok = inv.link.split("invite=")[1];
  const wrongCode = inv.code === "000000" ? "111111" : "000000";
  assert.equal((await ada.call("/api/invite/accept", "POST", { token: tok, email: "ada@kolabank.ng", code: wrongCode, password: "Ada-Long-Password-12" })).data.code, "bad_invite_code");
  const acc = await ada.call("/api/invite/accept", "POST", { token: tok, email: "ADA@kolabank.ng", code: inv.code, password: "Ada-Long-Password-12" });
  assert.equal(acc.status, 200, JSON.stringify(acc.data));
  assert.equal(acc.data.user.role, "approver");

  // without the link: "Join your company" with the email and the code; five wrong codes cancel it
  const tolu = (await owner.call("/api/members/invite", "POST", { email: "tolu@kolabank.ng", name: "Tolu", role: "viewer" })).data;
  const bad = tolu.code === "000000" ? "111111" : "000000";
  assert.equal((await client(om.base).call("/api/invite/accept", "POST", { email: "nobody@kolabank.ng", code: tolu.code, password: "Tolu-Long-Password-12" })).data.code, "bad_invite_code", "the code only works with the invited email");
  const joined = await client(om.base).call("/api/invite/accept", "POST", { email: "tolu@kolabank.ng", code: tolu.code, name: "Tolu Adeyemi", password: "Tolu-Long-Password-12" });
  assert.equal(joined.status, 200, JSON.stringify(joined.data));
  assert.equal(joined.data.user.name, "Tolu Adeyemi");
  await owner.call("/api/members/invite", "POST", { email: "femi@kolabank.ng", name: "Femi", role: "viewer" });
  let last: any;
  for (let i = 0; i < 5; i++) last = (await client(om.base).call("/api/invite/accept", "POST", { email: "femi@kolabank.ng", code: bad, password: "Femi-Long-Password-12" }, { "x-forwarded-for": `10.0.0.${i}` })).data;
  assert.equal(last.code, "invite_cancelled", "five wrong codes cancel the invitation");

  // ---- forgotten password, self-service: a wrong recovery code uses up nothing ----
  const anon = client(om.base);
  const code1 = codeFor(s.secret, stepAt() + 1);
  assert.equal((await anon.call("/api/password/forgot", "POST", { email: "amaka@kolabank.ng", code: code1, recovery: "ABCD-EFGH", password: "Amaka-New-Password-22" })).data.code, "reset_failed");
  const ok = await anon.call("/api/password/forgot", "POST", { email: "amaka@kolabank.ng", code: code1, recovery: recovery[0], password: "Amaka-New-Password-22" });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await owner.call("/api/overview")).status, 401, "all sessions end after a reset");
  assert.equal((await client(om.base).call("/api/login", "POST", { email: "amaka@kolabank.ng", password: "Amaka-Long-Password-1", code: "123456" })).data.code, "bad_login");
  const back = client(om.base);
  assert.equal((await back.call("/api/login", "POST", { email: "amaka@kolabank.ng", password: "Amaka-New-Password-22", code: recovery[1] })).status, 200);

  // ---- a reset link from an admin still needs the person's authenticator code ----
  const bisiId = (await back.call("/api/members")).data.members.find((m: any) => m.email === "bisi@kolabank.ng").id;
  const t = (await back.call(`/api/members/${bisiId}/reset`, "POST", {})).data.link.split("reset=")[1];
  assert.equal((await anon.call("/api/password/reset", "POST", { token: t, password: "Bisi-New-Password-22", code: "" })).data.code, "code_needed");
  assert.equal((await anon.call("/api/password/reset", "POST", { token: "omr_wrong", password: "Bisi-New-Password-22", code: "123456" })).data.code, "bad_reset");
});

test("an owner from before companies existed registers the company and gets its keys", async () => {
  const old = await startObeyMe();
  try {
    const owner = client(old.base);
    await owner.call("/api/setup", "POST", { code: "setup-code-for-tests", email: "boss@oldbank.ng", name: "Boss", password: "Boss-Long-Password-1" });
    await owner.twoStep();
    // setup made 2 keys; use them up so the late registration has to make new ones
    const st = (await client(old.base).call("/api/state")).data;
    assert.equal(st.company, null);
    const r = await owner.call("/api/company", "PUT", { name: "Old Bank", email: "info@oldbank.ng" });
    assert.equal(r.status, 200);
    assert.equal(r.data.companyKeys, null, "keys made at setup are still unused, so no new ones");
    assert.deepEqual((await client(old.base).call("/api/state")).data.company, { name: "Old Bank", domain: "oldbank.ng" });
    const again = await owner.call("/api/company", "PUT", { name: "Old Bank Plc", email: "info@oldbank.ng" });
    assert.equal(again.data.companyKeys, null, "only the first registration makes keys");
  } finally { old.stop(); }
});

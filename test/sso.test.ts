// Company sign-in (OpenID Connect) against a stand-in company login that
// behaves like Entra ID, Google or Okta: discovery, authorisation with PKCE,
// a token endpoint that signs ID tokens, and published keys.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { generateKeyPairSync, createHash, createHmac, sign as cryptoSign, randomBytes } from "node:crypto";
import { startObeyMe, client } from "./helpers.ts";
import { codeFor, stepAt } from "../src/totp.ts";

const cleanup: (() => void)[] = [];
after(() => cleanup.forEach((f) => f()));

const CLIENT_ID = "obeyme-kola", SECRET = "company-client-secret-123";
type Next = { claims?: Record<string, unknown>; tamper?: "aud" | "iss" | "nonce" | "expired" | "none" | "hs256" | "signature" | "otherKey" };

async function companyLogin() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" };
  const codes = new Map<string, { nonce: string; challenge: string; redirect: string; next: Next }>();
  const state = { next: {} as Next, issuer: "", tokenCalls: [] as { auth: string; form: URLSearchParams }[] };
  const sign = (header: object, claims: object, key = privateKey) => {
    const h = Buffer.from(JSON.stringify(header)).toString("base64url"), c = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return `${h}.${c}.${cryptoSign("sha256", Buffer.from(`${h}.${c}`), key).toString("base64url")}`;
  };
  const server: Server = createServer(async (req, res) => {
    const u = new URL(req.url!, state.issuer);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(body)); };
    if (u.pathname === "/.well-known/openid-configuration") return send(200, { issuer: state.issuer, authorization_endpoint: `${state.issuer}/authorize`, token_endpoint: `${state.issuer}/token`, jwks_uri: `${state.issuer}/jwks`, token_endpoint_auth_methods_supported: ["client_secret_basic"], code_challenge_methods_supported: ["S256"] });
    if (u.pathname === "/jwks") return send(200, { keys: [jwk] });
    if (u.pathname === "/authorize") {
      const q = u.searchParams;
      assert.equal(q.get("client_id"), CLIENT_ID);
      assert.equal(q.get("response_type"), "code");
      assert.equal(q.get("code_challenge_method"), "S256");
      assert.match(q.get("scope")!, /openid/);
      const code = randomBytes(12).toString("hex");
      codes.set(code, { nonce: q.get("nonce")!, challenge: q.get("code_challenge")!, redirect: q.get("redirect_uri")!, next: state.next });
      res.writeHead(302, { location: `${q.get("redirect_uri")}?code=${code}&state=${encodeURIComponent(q.get("state")!)}` });
      return res.end();
    }
    if (u.pathname === "/token" && req.method === "POST") {
      let body = ""; for await (const ch of req) body += ch;
      const form = new URLSearchParams(body);
      state.tokenCalls.push({ auth: String(req.headers.authorization ?? ""), form });
      const c = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      if (!c) return send(400, { error: "invalid_grant" });
      if (req.headers.authorization !== `Basic ${Buffer.from(`${CLIENT_ID}:${SECRET}`).toString("base64")}`) return send(401, { error: "invalid_client" });
      if (createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== c.challenge) return send(400, { error: "invalid_grant", error_description: "PKCE" });
      if (form.get("redirect_uri") !== c.redirect) return send(400, { error: "invalid_grant" });
      const t = Math.floor(Date.now() / 1000), n = c.next;
      const claims: any = { iss: state.issuer, aud: CLIENT_ID, sub: "sub-default", exp: t + 300, iat: t, nonce: c.nonce, email: "ada@kolabank.ng", name: "Ada Obi", ...n.claims };
      if (n.tamper === "aud") claims.aud = "someone-else";
      if (n.tamper === "iss") claims.iss = "https://evil.example";
      if (n.tamper === "nonce") claims.nonce = "replayed";
      if (n.tamper === "expired") { claims.exp = t - 600; claims.iat = t - 900; }
      let idToken = sign({ alg: "RS256", kid: "k1", typ: "JWT" }, claims);
      if (n.tamper === "none") idToken = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.`;
      if (n.tamper === "hs256") {
        const h = Buffer.from(JSON.stringify({ alg: "HS256", kid: "k1" })).toString("base64url"), p = Buffer.from(JSON.stringify(claims)).toString("base64url");
        idToken = `${h}.${p}.${createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`;
      }
      if (n.tamper === "signature") { const [h, , s] = idToken.split("."); idToken = `${h}.${Buffer.from(JSON.stringify({ ...claims, email: "owner@kolabank.ng" })).toString("base64url")}.${s}`; }
      if (n.tamper === "otherKey") idToken = sign({ alg: "RS256", kid: "k1" }, claims, other.privateKey);
      return send(200, { access_token: "at", token_type: "Bearer", id_token: idToken });
    }
    send(404, { error: "not_found" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  state.issuer = `http://127.0.0.1:${(server.address() as any).port}`;
  return { state, close: () => server.close() };
}

/** Clicks "Sign in with company login" and follows the redirects, as a browser would. */
async function companySignIn(base: string, opts: { breakState?: boolean; replay?: boolean } = {}) {
  const s = await fetch(`${base}/api/sso/start`, { redirect: "manual" });
  if (s.status !== 302) return { status: s.status, page: await s.text(), cookie: "" };
  const ssoCookie = s.headers.getSetCookie().find((c) => c.startsWith("om_sso="))!.split(";")[0];
  const a = await fetch(s.headers.get("location")!, { redirect: "manual" });
  let back = a.headers.get("location")!;
  if (opts.breakState) back = back.replace(/state=[^&]+/, "state=forged");
  const cb = await fetch(back, { headers: { cookie: ssoCookie }, redirect: "manual" });
  const page = await cb.text();
  const session = cb.headers.getSetCookie().find((c) => c.startsWith("om_session=") && !c.startsWith("om_session=;"));
  let replayStatus = 0;
  if (opts.replay) replayStatus = (await fetch(back, { headers: { cookie: ssoCookie }, redirect: "manual" })).status;
  return { status: cb.status, page, cookie: session ? session.split(";")[0] : "", replayStatus };
}
const as = (base: string, cookie: string) => {
  const c = client(base);
  const call = (path: string, method = "GET", body?: unknown) => c.call(path, method, body, { cookie });
  return call;
};

test("company sign-in: setup, invitations, two-step, refusals and tampered tokens", async () => {
  const idp = await companyLogin();
  const om = await startObeyMe();
  cleanup.push(() => { om.stop(); idp.close(); });

  // The owner sets up ObeyMe with a password, as today.
  const owner = client(om.base);
  await owner.call("/api/setup", "POST", { code: "setup-code-for-tests", email: "owner@kolabank.ng", name: "Owner One", password: "Owner-Long-Password-1" });
  const ownerSecret = await owner.twoStep();
  assert.deepEqual((await owner.call("/api/state")).data.sso, { enabled: false, label: null });
  assert.equal((await fetch(`${om.base}/api/sso/start`, { redirect: "manual" })).status, 404);

  // Settings: checked, the secret sealed and never returned.
  assert.equal((await owner.call("/api/sso/config", "PUT", { issuer: "ftp://x", clientId: CLIENT_ID, domains: "kolabank.ng" })).status, 400);
  assert.equal((await owner.call("/api/sso/config", "PUT", { issuer: idp.state.issuer, clientId: CLIENT_ID, domains: "" })).status, 400);
  assert.equal((await owner.call("/api/sso/config", "PUT", { issuer: idp.state.issuer, clientId: CLIENT_ID, domains: "kolabank.ng", autoJoin: "owner" })).status, 400, "nobody joins as owner automatically");
  const t = await owner.call("/api/sso/test", "POST", { issuer: idp.state.issuer });
  assert.equal(t.data.ok, true);
  assert.equal((await owner.call("/api/sso/test", "POST", { issuer: `${idp.state.issuer}/wrong` })).data.ok, false);
  const saved = await owner.call("/api/sso/config", "PUT", { issuer: idp.state.issuer, clientId: CLIENT_ID, clientSecret: SECRET, domains: "KolaBank.ng, @kola.gov.ng", label: "Kola Bank login" });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.config.domains, ["kolabank.ng", "kola.gov.ng"]);
  assert.equal(saved.data.config.hasSecret, true);
  assert.ok(!JSON.stringify(saved.data).includes(SECRET) && !JSON.stringify((await owner.call("/api/sso/config")).data).includes(SECRET), "the client secret is never sent back");
  assert.match(saved.data.redirectUri, /\/api\/sso\/callback$/);
  assert.deepEqual((await client(om.base).call("/api/state")).data.sso, { enabled: true, label: "Kola Bank login" });

  // Someone from the right domain who was never invited is refused.
  idp.state.next = { claims: { sub: "sub-stranger", email: "stranger@kolabank.ng" } };
  let r = await companySignIn(om.base);
  assert.equal(r.status, 403); assert.match(r.page, /Ask an admin to invite you/); assert.equal(r.cookie, "");

  // Wrong domain, unverified email: refused.
  idp.state.next = { claims: { sub: "sub-gmail", email: "ada@gmail.com" } };
  r = await companySignIn(om.base); assert.equal(r.status, 403); assert.match(r.page, /gmail\.com cannot sign in here/);
  idp.state.next = { claims: { sub: "sub-unv", email: "ada@kolabank.ng", email_verified: false } };
  r = await companySignIn(om.base); assert.equal(r.status, 403); assert.match(r.page, /not verified/);

  // An invited approver joins with the company login: no ObeyMe password, the invitation is used up.
  await owner.call("/api/members/invite", "POST", { email: "ada@kolabank.ng", name: "Ada", role: "approver" });
  idp.state.next = { claims: { sub: "sub-ada", email: "Ada@KolaBank.ng", name: "Ada Obi" } };
  r = await companySignIn(om.base);
  assert.equal(r.status, 200, r.page); assert.match(r.page, /http-equiv="refresh"/); assert.ok(r.cookie);
  const tokenCall = idp.state.tokenCalls.at(-1)!;
  assert.ok(tokenCall.form.get("code_verifier"), "PKCE verifier sent"); assert.ok(!tokenCall.form.get("client_secret"), "secret sent in the header, not the body");
  const ada = as(om.base, r.cookie);
  let st = (await ada("/api/state")).data;
  assert.equal(st.user.role, "approver"); assert.equal(st.user.company, true); assert.equal(st.user.password, false); assert.equal(st.twoStepNeeded, true);
  assert.equal((await ada("/api/overview")).status, 403, "nothing before two-step login");
  const s2 = (await ada("/api/2fa/start", "POST", {})).data;
  assert.equal((await ada("/api/2fa/confirm", "POST", { code: codeFor(s2.secret, stepAt()) })).status, 200);
  assert.equal((await ada("/api/overview")).status, 200);
  assert.equal((await ada("/api/password", "POST", { current: "", password: "Some-New-Password-1" })).data.code, "no_password");
  assert.equal((await owner.call("/api/members")).data.invites.length, 0, "invitation used up");

  // Next time Ada signs in, her ObeyMe code is asked for, and she cannot reset her authenticator by starting setup again.
  r = await companySignIn(om.base);
  const ada2 = as(om.base, r.cookie);
  st = (await ada2("/api/state")).data;
  assert.equal(st.twoStepNeeded, true); assert.equal(st.user.twoStep, true);
  assert.equal((await ada2("/api/2fa/start", "POST", {})).data.code, "already_on");
  assert.equal((await ada2("/api/overview")).status, 403);
  assert.equal((await ada2("/api/2fa/verify", "POST", { code: "000000" })).status, 400);
  assert.equal((await ada2("/api/2fa/verify", "POST", { code: codeFor(s2.secret, stepAt() + 1) })).status, 200);
  assert.equal((await ada2("/api/overview")).status, 200);

  // The owner links their existing account by email; their own code is still needed.
  idp.state.next = { claims: { sub: "sub-owner", email: "owner@kolabank.ng", name: "Owner One" } };
  r = await companySignIn(om.base);
  const own2 = as(om.base, r.cookie);
  assert.equal((await own2("/api/state")).data.user.company, true);
  assert.equal((await own2("/api/2fa/verify", "POST", { code: codeFor(ownerSecret, stepAt() + 1) })).status, 200);
  // Another company identity with the owner's email cannot take the account.
  idp.state.next = { claims: { sub: "sub-impostor", email: "owner@kolabank.ng" } };
  r = await companySignIn(om.base); assert.equal(r.status, 403); assert.match(r.page, /different company account/);

  // Tampered or wrong tokens: never a session.
  for (const tamper of ["aud", "iss", "nonce", "expired", "none", "hs256", "signature", "otherKey"] as const) {
    idp.state.next = { claims: { sub: "sub-ada", email: "ada@kolabank.ng" }, tamper };
    r = await companySignIn(om.base);
    assert.equal(r.status, 401, `${tamper}: ${r.page}`); assert.equal(r.cookie, "", tamper); assert.match(r.page, /could not be trusted/);
  }
  // A forged state, and replaying a finished sign-in.
  idp.state.next = { claims: { sub: "sub-ada", email: "ada@kolabank.ng" } };
  r = await companySignIn(om.base, { breakState: true }); assert.equal(r.status, 400); assert.equal(r.cookie, "");
  r = await companySignIn(om.base, { replay: true }); assert.equal(r.status, 200); assert.equal(r.replayStatus, 400);
  const noCookie = await fetch(`${om.base}/api/sso/callback?code=x&state=y`, { redirect: "manual" });
  assert.equal(noCookie.status, 400);

  // Trusting the company's two-step login: only when it says a second factor was checked.
  await owner.call("/api/sso/config", "PUT", { issuer: idp.state.issuer, clientId: CLIENT_ID, domains: "kolabank.ng", label: "Kola Bank login", trustMfa: true });
  idp.state.next = { claims: { sub: "sub-ada", email: "ada@kolabank.ng", amr: ["pwd", "mfa"] } };
  r = await companySignIn(om.base);
  assert.equal(r.status, 200, r.page);
  assert.equal((await as(om.base, r.cookie)("/api/state")).data.twoStepNeeded, false, "the secret was kept when not resent");
  idp.state.next = { claims: { sub: "sub-ada", email: "ada@kolabank.ng", amr: ["pwd"] } };
  r = await companySignIn(om.base);
  assert.equal((await as(om.base, r.cookie)("/api/state")).data.twoStepNeeded, true);

  // Anyone from the domain may join, as the chosen role.
  await owner.call("/api/sso/config", "PUT", { issuer: idp.state.issuer, clientId: CLIENT_ID, domains: "kolabank.ng", autoJoin: "viewer" });
  idp.state.next = { claims: { sub: "sub-new", email: "new@kolabank.ng", name: "New Person" } };
  r = await companySignIn(om.base); assert.equal(r.status, 200);
  assert.equal((await as(om.base, r.cookie)("/api/state")).data.user.role, "viewer");

  // Removing someone's access here stops company sign-in too.
  const members = (await owner.call("/api/members")).data.members;
  const newId = members.find((m: any) => m.email === "new@kolabank.ng").id;
  await owner.call(`/api/members/${newId}`, "PATCH", { disabled: true });
  r = await companySignIn(om.base); assert.equal(r.status, 403); assert.match(r.page, /access has been removed/);

  // Requiring company sign-in: password users stop, owners keep theirs as the way in.
  const viewer = client(om.base);
  const inv = (await owner.call("/api/members/invite", "POST", { email: "pw@kolabank.ng", name: "Pw User", role: "viewer" })).data;
  assert.equal((await viewer.call("/api/invite/accept", "POST", { token: inv.link.split("=")[1], email: "pw@kolabank.ng", code: inv.code, password: "Viewer-Long-Password-1" })).status, 200);
  await owner.call("/api/sso/config", "PUT", { issuer: idp.state.issuer, clientId: CLIENT_ID, domains: "kolabank.ng", ssoOnly: true });
  assert.equal((await client(om.base).call("/api/login", "POST", { email: "pw@kolabank.ng", password: "Viewer-Long-Password-1" })).data.code, "sso_only");
  const inv2 = (await owner.call("/api/members/invite", "POST", { email: "late@kolabank.ng", name: "Late", role: "viewer" })).data;
  assert.equal((await client(om.base).call("/api/invite/accept", "POST", { token: inv2.link.split("=")[1], email: "late@kolabank.ng", code: inv2.code, password: "Late-Long-Password-12" })).data.code, "sso_only");
  // (The owner's newest codes are used up above, so the password passing and a code being asked for shows the way in is open.)
  assert.equal((await client(om.base).call("/api/login", "POST", { email: "owner@kolabank.ng", password: "Owner-Long-Password-1" })).data.code, "code_needed");

  // Only owners and admins change it; every change is a receipt; the chain still checks.
  assert.equal((await ada("/api/sso/config", "PUT", { issuer: idp.state.issuer, clientId: "x", domains: "evil.ng" })).status, 403);
  const kinds = (await owner.call("/api/receipts?limit=200")).data.receipts.map((x: any) => x.body.kind);
  assert.ok(kinds.includes("admin.sso-configured")); assert.ok(kinds.includes("admin.sso-joined"));
  assert.equal((await owner.call("/api/receipts/verify")).data.ok, true);

  // Turning it off: the button disappears.
  await owner.call("/api/sso/config", "DELETE");
  assert.equal((await client(om.base).call("/api/state")).data.sso.enabled, false);
});

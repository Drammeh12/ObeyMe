/**
 * The dashboard's API (/api/...), for people signed in with a session.
 * Every change a person makes is recorded as a receipt with who made it.
 */
import * as human from "./human.ts";
import * as packs from "./packs.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { db, now, setting, setSetting, HOSTED, inSpace, lookup, spaceExists, syncLookup, createSpace, companyCount } from "./db.ts";
import { open, seal, masterFromEnv, receiptKeyId, sha256 } from "./crypto.ts";
import { HttpError, json, readJson, clientIp, cookies, sameSite, sessionCookie, limiter, clean } from "./http.ts";
import * as auth from "./auth.ts";
import * as reg from "./registry.ts";
import { issue, list as listReceipts, get as getReceipt, verifyChain, exportAll } from "./receipts.ts";
import { actionsList, action, decide, delegations, revokeDelegation, killed } from "./actions.ts";
import * as licence from "./licence.ts";
import * as shield from "./shield.ts";
import * as install from "./location.ts";
import * as backup from "./backup.ts";
import * as readiness from "./readiness.ts";
import * as residency from "./residency.ts";
import * as sso from "./sso.ts";
import { guardUrl } from "./netguard.ts";
import { chatAs, sensitiveWords } from "./gateway.ts";
import * as vault from "./vault.ts";
import { leakedPassword, LEAKED } from "./pwned.ts";
import * as passkeys from "./passkeys.ts";
import { registrationOptions, loginOptions, verifyRegistration, verifyLogin, requestOrigin, PasskeyError } from "./webauthn.ts";
import { checkPassword } from "./crypto.ts";
/** Passwords found in data breaches are refused (checked privately; see pwned.ts). */
async function refuseLeaked(p: unknown): Promise<void> { const n = await leakedPassword(String(p ?? "")); if (n) throw new HttpError(400, LEAKED(n), "leaked_password"); }
import { readFileSync } from "node:fs";
import { VERSION } from "./version.ts";

const loginLimit = limiter(10, 15 * 60_000);
const anyLimit = limiter(600, 60_000);
// Generous: a whole office may sign in from one address at 9am. The password check happens at the company login.
const ssoLimit = limiter(300, 15 * 60_000);

type Who = { user: auth.User; twoStep: boolean; tokenHash: string; ip: string };
const actor = (w: Who) => ({ id: w.user.id, email: w.user.email });
function need(w: Who, p: auth.Perm) { if (!auth.can(w.user.role, p)) throw new HttpError(403, "Your role does not allow this.", "forbidden"); }
function record(w: Who, kind: string, reason: string, detail: Record<string, unknown> = {}, agent?: reg.Agent) {
  issue({ kind, decision: "RECORD", reason, policy: "administration", actor: actor(w), agent: agent ? { id: agent.id, name: agent.name, owner: agent.ownerName } : null, detail });
}
const agentOr404 = (aid: string) => { const a = reg.agent(aid); if (!a) throw new HttpError(404, "No such agent.", "not_found"); return a; };

function overview() {
  const ags = reg.agents();
  const day = now().slice(0, 10);
  const r = db.prepare("SELECT decision, COUNT(*) AS n FROM receipts WHERE at >= ? GROUP BY decision").all(day) as any[];
  const byDecision = Object.fromEntries(r.map((x) => [x.decision, x.n]));
  const ps = reg.providers();
  return {
    agents: { active: ags.filter((a) => a.status === "active").length, paused: ags.filter((a) => a.status === "paused").length, revoked: ags.filter((a) => a.status === "revoked").length },
    pending: (db.prepare("SELECT COUNT(*) AS n FROM actions WHERE status = 'pending' AND expires_at > ?").get(now()) as any).n,
    today: { allowed: (byDecision.ALLOW ?? 0) + (byDecision.RESTRICT ?? 0), refused: byDecision.DENY ?? 0, held: byDecision.REQUIRE_APPROVAL ?? 0, hidden: byDecision.RESTRICT ?? 0 },
    providers: ps.map((p) => ({ id: p.id, name: p.name, location: p.location, locationText: reg.LOCATION_TEXT[p.location], maxLevel: p.maxLevel, enabled: p.enabled, healthy: !!p.lastOkAt && !p.lastError, lastError: p.lastError })),
    sovereignty: {
      level34: ps.filter((p) => p.enabled && p.maxLevel >= 3).map((p) => p.name),
      outside: ps.filter((p) => p.enabled && p.location === "outside").map((p) => ({ name: p.name, maxLevel: p.maxLevel, authorisationRef: p.authorisationRef })),
      keyFromEnv: masterFromEnv(), logging: setting("logging", "hash"),
    },
    kill: killed(),
    licence: { enabled: licence.enabled(), state: licence.state(), suspended: licence.suspended().on },
    receipts: (db.prepare("SELECT COUNT(*) AS n FROM receipts").get() as any).n,
    shield: { connected: shield.connected(), target: shield.target() },
    recent: listReceipts({ limit: 8 }).map((x) => ({ id: x.id, at: x.body.at, kind: x.body.kind, decision: x.body.decision, reason: x.body.reason, agent: x.body.agent?.name ?? null })),
  };
}

// Hosted: which company a request belongs to. Signed-in requests carry it in a
// cookie; sign-in, joining and resets find it from the email, key or link sent.
const BY_BODY = new Set(["/api/login", "/api/login/passkey", "/api/password/forgot", "/api/invite/accept", "/api/join", "/api/join/status", "/api/password/reset"]);
const MAX_COMPANIES = Number(process.env.OBEYME_MAX_COMPANIES || 1000);
export async function api(req: IncomingMessage, res: ServerResponse, url: URL, path: string, method: string): Promise<boolean> {
  if (!path.startsWith("/api/")) return false;
  if (!HOSTED) return apiInner(req, res, url, path, method);
  let sid: string | null = null;
  if (method === "POST" && BY_BODY.has(path)) {
    let b: any = {};
    try { b = await readJson(req); } catch { /* the handler reports a bad body */ }
    const email = clean(b.email, 254).toLowerCase();
    if (path === "/api/join") sid = lookup("ckey", sha256(String(b.key ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")));
    else if (path === "/api/join/status") sid = lookup("join", sha256(String(b.token ?? "")));
    else if (path === "/api/password/reset") sid = lookup("reset", sha256(String(b.token ?? "")));
    else if (path === "/api/login/passkey") sid = lookup("passkey", String(b.credential?.id ?? "").replace(/=+$/, ""));
    else sid = lookup("email", email);
    if (!sid && path === "/api/join") return json(res, 403, { error: "That company key is not right, or it was already used. Ask your company for an invitation instead.", code: "bad_key" }), true;
  } else {
    const c = cookies(req).om_space;
    if (c && spaceExists(c)) sid = c;
  }
  if (!sid) (req as any)._visitor = true;
  return inSpace(sid ?? "main", async () => {
    const out = await apiInner(req, res, url, path, method);
    if (method !== "GET") { try { syncLookup(); } catch (e) { console.error("lookup:", e); } }
    return out;
  });
}

async function apiInner(req: IncomingMessage, res: ServerResponse, url: URL, path: string, method: string): Promise<boolean> {
  const ip = clientIp(req);
  try {
    if (!anyLimit(ip)) throw new HttpError(429, "Too many requests. Wait a minute.", "rate_limited");
    if (method !== "GET" && !sameSite(req)) throw new HttpError(403, "Blocked: this request did not come from this site.", "cross_site");

    // ---------- without a session ----------
    if (method === "GET" && path === "/api/state") {
      if (HOSTED && (req as any)._visitor) return json(res, 200, { hosted: true, setup: false, user: null, twoStepNeeded: false, roles: auth.ROLE_TEXT, installation: install.facts(), rules: packs.publicPack(), humanCheck: human.required(), shield: { connected: shield.connected() }, sso: { enabled: false, label: null }, company: null, version: VERSION }), true;
      const s = auth.session(cookies(req).om_session);
      return json(res, 200, { setup: auth.needsSetup(), user: s ? reg.publicUser(s.user) : null, twoStepNeeded: s ? !s.twoStep : false, roles: auth.ROLE_TEXT, installation: install.facts(), rules: packs.publicPack(), humanCheck: human.required(), shield: { connected: shield.connected() }, sso: { enabled: sso.enabled(), label: sso.config()?.label ?? null }, company: auth.org() ? { name: auth.org()!.name, domain: auth.org()!.domain } : null, hosted: HOSTED, version: VERSION }), true;
    }
    // ---------- the live face check, before an account is opened (see human.ts) ----------
    if (method === "POST" && path.startsWith("/api/human/")) {
      // Starting and answering are limited like sign-in; the computer asking "is the phone done yet?" is not.
      if ((path === "/api/human/start" || path === "/api/human/result") && !loginLimit(`human:${ip}:${path}`)) throw new HttpError(429, "Too many checks from this connection. Wait 15 minutes.", "rate_limited");
      const b = await readJson(req);
      if (path === "/api/human/start") return json(res, 200, human.start()), true;
      if (path === "/api/human/phone") return json(res, 200, human.forPhone(b)), true;
      if (path === "/api/human/result") return json(res, 200, human.submit(b)), true;
      if (path === "/api/human/status") return json(res, 200, human.status(b)), true;
    }
    if (method === "POST" && path === "/api/setup") {
      if (!loginLimit(`setup:${ip}`)) throw new HttpError(429, "Too many attempts. Wait 15 minutes.", "rate_limited");
      const b = await readJson(req);
      if (b.company !== undefined && !auth.needsSetup() && !HOSTED) throw new HttpError(409, "This installation already has an owner.", "already_set_up");
      if (b.company !== undefined) { if (String(b.company ?? "").trim().length < 2) throw new HttpError(400, "Enter your company's name.", "bad_company"); if (!auth.validEmail(String(b.companyEmail || b.email || "").trim())) throw new HttpError(400, "Enter your company's business email.", "bad_company_email"); }
      await refuseLeaked(b.password);
      const register = (code: string) => {
        const u = auth.createOwner(code, String(b.email ?? ""), String(b.name ?? ""), String(b.password ?? ""));
        const o = b.company !== undefined ? auth.setOrg(String(b.company), String(b.companyEmail || b.email)) : null;
        // Hosted accounts add their company after signing in; the keys come with it.
        const keys = o || !HOSTED ? auth.newCompanyKeys(u) : [];
        issue({ kind: "admin.setup", decision: "RECORD", reason: `${u.name} set up this ObeyMe ${HOSTED ? "company account" : "installation"} as its first owner${o ? ` for ${o.name}` : ""}, and ${keys.length} company keys were made.`, policy: "administration", actor: { id: u.id, email: u.email } });
        const t = auth.startSession(u.id, ip, false);
        if (HOSTED) syncLookup();
        return json(res, 200, { user: reg.publicUser(u), twoStepNeeded: true, companyKeys: keys }, { "Set-Cookie": sessionCookie(t, auth.SESSION_SECONDS) }), true;
      };
      if (!HOSTED) return register(String(b.code ?? ""));
      // Hosted: anyone can create a company account. Check everything first, then give it its own space.
      const email = clean(b.email, 254).toLowerCase();
      if (!auth.validEmail(email)) throw new HttpError(400, "Enter a valid email address.", "bad_email");
      if (String(b.name ?? "").trim().length < 2) throw new HttpError(400, "Enter your name.", "bad_name");
      auth.checkNewPassword(b.password);
      if (lookup("email", email)) throw new HttpError(409, "There is already an ObeyMe account with that email. Sign in instead.", "exists");
      if (companyCount() >= MAX_COMPANIES) throw new HttpError(503, "New company accounts are paused for now. Contact Bash Lucent.", "full");
      human.consume(b.humanId, b.humanSecret);
      const id = createSpace(clean(b.company, 120) || clean(b.name, 80));
      return inSpace(id, () => register(auth.setupCode()!));
    }
    // Passkeys: sign in with a fingerprint, face or device PIN (alone, or after the password).
    if (method === "POST" && path === "/api/login/passkey/options") {
      if (!loginLimit(`pk:${ip}`)) throw new HttpError(429, "Too many sign-in attempts. Wait 15 minutes.", "rate_limited");
      return json(res, 200, { options: loginOptions({ rpId: requestOrigin(req).rpId }) }), true;
    }
    if (method === "POST" && path === "/api/login/passkey") {
      if (!loginLimit(`pk:${ip}`)) throw new HttpError(429, "Too many sign-in attempts. Wait 15 minutes.", "rate_limited");
      const b = await readJson(req);
      const { origin, rpId } = requestOrigin(req);
      let v;
      try { v = verifyLogin(b.credential, { rpId, origins: [origin], find: (id) => passkeys.find(id) }); }
      catch (e) { shield.loginFailed(ip, ""); throw new HttpError(401, e instanceof PasskeyError ? e.message : "The passkey did not work.", "bad_passkey"); }
      const owner = (v.passkey as any).userId as string;
      const u = auth.userById(owner);
      if (!u || u.disabled) throw new HttpError(401, "This account is switched off. Ask your company's owner or admin.", "bad_login");
      if (setting<any>("sso", null)?.ssoOnly && u.role !== "owner") throw new HttpError(403, "Your organisation signs in with its company login. Use the company sign-in button.", "sso_only");
      passkeys.used(v.passkey.id, v.signCount);
      shield.loginOk(ip, u.email);
      const t = auth.startSession(u.id, ip, true);
      return json(res, 200, { user: reg.publicUser(u), twoStepNeeded: false }, { "Set-Cookie": sessionCookie(t, auth.SESSION_SECONDS) }), true;
    }
    if (method === "POST" && path === "/api/login") {
      const b = await readJson(req);
      const email = clean(b.email, 254).toLowerCase();
      if (!loginLimit(`ip:${ip}`) || !loginLimit(`email:${email}`)) throw new HttpError(429, "Too many sign-in attempts. Wait 15 minutes.", "rate_limited");
      const locked = auth.lockedFor("login", email);
      if (locked) throw auth.lockedError(locked);
      // With a passkey answer: it must belong to the person whose password this is.
      const pk = b.credential ? (userId: string) => {
        try {
          const { origin, rpId } = requestOrigin(req);
          const v = verifyLogin(b.credential, { rpId, origins: [origin], find: (id) => passkeys.find(id) });
          if ((v.passkey as any).userId !== userId) return false;
          passkeys.used(v.passkey.id, v.signCount);
          return true;
        } catch { return false; }
      } : undefined;
      try {
        const r = auth.login(email, String(b.password ?? ""), String(b.code ?? ""), ip, pk);
        auth.clearFails("login", email);
        if (r.twoStep) shield.loginOk(ip, email);
        return json(res, 200, { user: reg.publicUser(r.user), twoStepNeeded: !r.twoStep }, { "Set-Cookie": sessionCookie(r.token, auth.SESSION_SECONDS) }), true;
      } catch (e) {
        if (e instanceof HttpError && e.code !== "code_needed") shield.loginFailed(ip, email);
        if (e instanceof HttpError && (e.code === "bad_login" || e.code === "bad_code" || e.code === "bad_passkey")) { const m = auth.noteFail("login", email); if (m) throw auth.lockedError(m); }
        throw e;
      }
    }
    if (method === "GET" && (path === "/api/sso/start" || path === "/api/sso/callback")) {
      if (!ssoLimit(`sso:${ip}`)) throw new HttpError(429, "Too many sign-in attempts. Wait 15 minutes.", "rate_limited");
      if (path === "/api/sso/start") await sso.start(req, res);
      else await sso.callback(req, res, url, ip);
      return true;
    }
    if (method === "POST" && path === "/api/invite/accept") {
      if (!loginLimit(`invite:${ip}`)) throw new HttpError(429, "Too many attempts. Wait 15 minutes.", "rate_limited");
      const b = await readJson(req);
      const email = clean(b.email, 254).toLowerCase();
      if (!loginLimit(`invite:${email}`)) throw new HttpError(429, "Too many attempts. Wait 15 minutes.", "rate_limited");
      let r;
      await refuseLeaked(b.password);
      try { r = auth.acceptInvite(String(b.token ?? ""), email, String(b.code ?? ""), String(b.password ?? ""), ip, String(b.name ?? "")); }
      catch (e) { if (e instanceof HttpError && (e.code === "bad_invite_code" || e.code === "invite_cancelled")) shield.loginFailed(ip, email); throw e; }
      issue({ kind: "admin.member-joined", decision: "RECORD", reason: `${r.user.name} accepted an invitation as ${r.user.role}.`, policy: "administration", actor: { id: r.user.id, email: r.user.email } });
      return json(res, 200, { user: reg.publicUser(r.user), twoStepNeeded: true }, { "Set-Cookie": sessionCookie(r.token, auth.SESSION_SECONDS) }), true;
    }

    if (method === "POST" && path === "/api/join") {
      const b = await readJson(req);
      const email = clean(b.email, 254).toLowerCase();
      if (!loginLimit(`join:${ip}`) || !loginLimit(`join:${email}`)) throw new HttpError(429, "Too many attempts. Wait 15 minutes.", "rate_limited");
      try {
        await refuseLeaked(b.password);
        human.consume(b.humanId, b.humanSecret);
        const r = auth.requestToJoin(email, String(b.name ?? ""), String(b.password ?? ""), String(b.key ?? ""));
        issue({ kind: "admin.join-requested", decision: "RECORD", reason: `${email} asked to join with a company key; the key was used up and the request waits for an owner or admin.`, policy: "administration", actor: { id: r.request.id, email } });
        return json(res, 201, { requestToken: r.token, status: "pending" }), true;
      } catch (e) {
        if (e instanceof HttpError && e.code === "bad_key") shield.loginFailed(ip, email);
        throw e;
      }
    }
    if (method === "POST" && path === "/api/join/status") {
      if (!anyLimit(`joinstatus:${ip}`)) throw new HttpError(429, "Too many requests. Wait a minute.", "rate_limited");
      const r = auth.joinStatus(String((await readJson(req)).token ?? ""), ip);
      if (r.token && r.user) return json(res, 200, { status: "accepted", user: reg.publicUser(r.user), twoStepNeeded: true }, { "Set-Cookie": sessionCookie(r.token, auth.SESSION_SECONDS) }), true;
      return json(res, 200, { status: r.status }), true;
    }
    if (method === "POST" && path === "/api/password/forgot") {
      const b = await readJson(req);
      const email = clean(b.email, 254).toLowerCase();
      if (!loginLimit(`reset:${ip}`) || !loginLimit(`reset:${email}`)) throw new HttpError(429, "Too many attempts. Wait 15 minutes.", "rate_limited");
      const rLocked = auth.lockedFor("reset", email);
      if (rLocked) throw new HttpError(423, `Too many wrong attempts. Try again in ${rLocked} minute${rLocked === 1 ? "" : "s"}, or ask your company's owner or admin for a reset link.`, "locked");
      try {
        await refuseLeaked(b.password);
        const u = auth.resetWithCodes(email, String(b.code ?? ""), String(b.recovery ?? ""), String(b.password ?? ""));
        auth.clearFails("reset", email); auth.clearFails("login", email);
        issue({ kind: "admin.password-reset", decision: "RECORD", reason: `${u.name} reset their password with their authenticator and a recovery code; all their sessions were ended.`, policy: "administration", actor: { id: u.id, email: u.email } });
        return json(res, 200, { ok: true }), true;
      } catch (e) {
        if (e instanceof HttpError && e.code === "reset_failed") { shield.loginFailed(ip, email); auth.noteFail("reset", email); }
        throw e;
      }
    }
    if (method === "POST" && path === "/api/password/reset") {
      if (!loginLimit(`resetlink:${ip}`)) throw new HttpError(429, "Too many attempts. Wait 15 minutes.", "rate_limited");
      const b = await readJson(req);
      await refuseLeaked(b.password);
      const u = auth.useResetLink(String(b.token ?? ""), String(b.password ?? ""), String(b.code ?? ""));
      auth.clearFails("login", u.email);
      issue({ kind: "admin.password-reset", decision: "RECORD", reason: `${u.name} set a new password with a reset link; all their sessions were ended.`, policy: "administration", actor: { id: u.id, email: u.email } });
      return json(res, 200, { ok: true }), true;
    }

    // ---------- signed in ----------
    const s = auth.session(cookies(req).om_session);
    if (!s) throw new HttpError(401, "Please sign in.", "signed_out");
    const w: Who = { ...s, ip };
    if (method === "POST" && path === "/api/logout") return auth.endSession(s.tokenHash), json(res, 200, { ok: true }, { "Set-Cookie": sessionCookie("", 0) }), true;
    if (method === "POST" && path === "/api/2fa/verify") {
      if (!loginLimit(`verify:${w.user.id}`)) throw new HttpError(429, "Too many attempts. Wait 15 minutes.", "rate_limited");
      try { auth.verifySecondStep(w.user, String((await readJson(req)).code ?? ""), s.tokenHash); }
      catch (e) { shield.loginFailed(ip, w.user.email); throw e; }
      shield.loginOk(ip, w.user.email);
      return json(res, 200, { ok: true }), true;
    }
    if (method === "POST" && path === "/api/2fa/start") return json(res, 200, auth.startTwoStep(w.user)), true;
    // Passkeys. A passkey is two-step login in one (the device checks a fingerprint, face or PIN).
    if (method === "GET" && path === "/api/passkeys") return json(res, 200, { passkeys: passkeys.list(w.user.id) }), true;
    if (method === "POST" && path === "/api/passkeys/options") {
      if (!loginLimit(`pk-add:${w.user.id}`)) throw new HttpError(429, "Too many attempts. Wait 15 minutes.", "rate_limited");
      const b = await readJson(req);
      // Already protected: adding another way in needs the password (if the person has one).
      if (s.twoStep && w.user.password) {
        const row = db.prepare("SELECT pass_hash FROM users WHERE id = ?").get(w.user.id) as any;
        if (!checkPassword(String(b.password ?? ""), row?.pass_hash ?? null)) throw new HttpError(400, "Your password is not right.", "bad_password");
      }
      const o = registrationOptions({ rpId: requestOrigin(req).rpId, rpName: "ObeyMe", userHandle: passkeys.handle(w.user.id), userName: w.user.email, displayName: w.user.name, exclude: passkeys.ids(w.user.id).map((x) => x.id), subject: w.user.id });
      return json(res, 200, { options: o }), true;
    }
    if (method === "POST" && path === "/api/passkeys") {
      const b = await readJson(req);
      const { origin, rpId } = requestOrigin(req);
      let p;
      try { p = verifyRegistration(b.credential, { rpId, origins: [origin] }); }
      catch (e) { throw new HttpError(400, e instanceof PasskeyError ? e.message : "The passkey did not work.", "bad_passkey"); }
      if (p.subject !== w.user.id) throw new HttpError(400, "That passkey request was for a different person.", "bad_passkey");
      const name = clean(b.name, 60) || "Passkey";
      try { passkeys.add(w.user.id, p, name); } catch (e) { throw new HttpError(400, e instanceof Error && /20 passkeys/.test(e.message) ? e.message : "This passkey is already added.", "bad_passkey"); }
      if (!s.twoStep) db.prepare("UPDATE sessions SET two_step = 1 WHERE token_hash = ?").run(s.tokenHash);
      record(w, "admin.passkey-added", `${w.user.name} added a passkey ("${name}") to sign in with a fingerprint, face or device PIN.`);
      return json(res, 200, { passkeys: passkeys.list(w.user.id) }), true;
    }
    const pkDel = path.match(/^\/api\/passkeys\/([A-Za-z0-9_-]{8,1400})$/);
    if (method === "DELETE" && pkDel) {
      if (!passkeys.remove(w.user.id, pkDel[1])) throw new HttpError(404, "Not found.", "not_found");
      record(w, "admin.passkey-removed", `${w.user.name} removed a passkey.`);
      return json(res, 200, { passkeys: passkeys.list(w.user.id) }), true;
    }
    if (method === "POST" && path === "/api/2fa/confirm") {
      const codes = auth.confirmTwoStep(w.user, String((await readJson(req)).code ?? ""), s.tokenHash);
      record(w, "admin.two-step", `${w.user.name} turned on two-step login.`);
      return json(res, 200, { recoveryCodes: codes }), true;
    }
    if (!s.twoStep) throw new HttpError(403, "Set up two-step login first.", "two_step_required");

    if (method === "POST" && path === "/api/password") {
      const b = await readJson(req);
      if (!loginLimit(`password:${w.user.id}`)) throw new HttpError(429, "Too many attempts. Wait 15 minutes.", "rate_limited");
      await refuseLeaked(b.password);
      auth.changePassword(w.user, String(b.current ?? ""), String(b.password ?? ""), s.tokenHash);
      record(w, "admin.password-changed", `${w.user.name} changed their password; their other sessions were ended.`);
      return json(res, 200, { ok: true }), true;
    }
    if (method === "GET" && path === "/api/me") return json(res, 200, { user: reg.publicUser(w.user), can: Object.fromEntries((["view", "approve", "audit", "manage", "members"] as auth.Perm[]).map((p) => [p, auth.can(w.user.role, p)])), joinRequests: auth.can(w.user.role, "members") ? auth.pendingRequests() : 0 }), true;
    if (method === "GET" && path === "/api/overview") return json(res, 200, overview()), true;

    // ---------- providers and models ----------
    if (path === "/api/providers" && method === "GET") return json(res, 200, { providers: reg.providers(), models: reg.models(), levels: reg.LEVEL_TEXT, locations: reg.LOCATION_TEXT }), true;
    if (path === "/api/providers" && method === "POST") {
      need(w, "manage");
      const pb = await readJson(req);
      await guardUrl(String(pb.baseUrl ?? ""), "Address");
      const p = reg.saveProvider(pb);
      record(w, "admin.provider-added", `Added AI provider ${p.name} (${reg.LOCATION_TEXT[p.location]}, up to Level ${p.maxLevel}).`, { provider: p.id, location: p.location, maxLevel: p.maxLevel, authorisationRef: p.authorisationRef });
      return json(res, 201, { provider: p }), true;
    }
    const pm = path.match(/^\/api\/providers\/(prv_[0-9a-f]{20})(\/test)?$/);
    if (pm) {
      const p = reg.provider(pm[1]);
      if (!p) throw new HttpError(404, "No such provider.", "not_found");
      need(w, "manage");
      if (method === "PATCH" && !pm[2]) {
        const pb = await readJson(req);
        await guardUrl(String(pb.baseUrl ?? p.baseUrl), "Address");
        const n = reg.saveProvider(pb, p);
        record(w, "admin.provider-changed", `Changed AI provider ${n.name} (${reg.LOCATION_TEXT[n.location]}, up to Level ${n.maxLevel}${n.enabled ? "" : ", switched off"}).`, { provider: n.id, location: n.location, maxLevel: n.maxLevel, enabled: n.enabled });
        return json(res, 200, { provider: n }), true;
      }
      if (method === "POST" && pm[2]) {
        const key = reg.providerKey(p.id);
        await guardUrl(p.baseUrl, "Address");
        try {
          const r = await fetch(`${p.baseUrl}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, redirect: "manual", signal: AbortSignal.timeout(15_000) });
          const body: any = await r.json().catch(() => null);
          reg.providerHealth(p.id, r.ok, r.ok ? "" : `answered ${r.status}`);
          return json(res, 200, { ok: r.ok, status: r.status, models: Array.isArray(body?.data) ? body.data.map((m: any) => String(m.id)).slice(0, 100) : [] }), true;
        } catch (e) {
          reg.providerHealth(p.id, false, (e as Error).message);
          return json(res, 200, { ok: false, error: `Could not reach ${p.baseUrl}: ${(e as Error).message}` }), true;
        }
      }
    }
    if (path === "/api/models" && method === "POST") {
      need(w, "manage");
      const m = reg.addModel(await readJson(req));
      record(w, "admin.model-added", `Made ${m.upstream} available as "${m.alias}".`, { model: m.id, provider: m.providerId });
      return json(res, 201, { model: m }), true;
    }
    const mm = path.match(/^\/api\/models\/(mdl_[0-9a-f]{20})$/);
    if (mm && method === "DELETE") {
      need(w, "manage");
      if (!reg.removeModel(mm[1])) throw new HttpError(404, "No such model.", "not_found");
      record(w, "admin.model-removed", `Removed model ${mm[1]}.`);
      return json(res, 200, { ok: true }), true;
    }

    // ---------- agents ----------
    if (path === "/api/agents" && method === "GET") return json(res, 200, { agents: reg.agents(), people: auth.users().filter((u) => !u.disabled).map((u) => ({ id: u.id, name: u.name })) }), true;
    if (path === "/api/agents" && method === "POST") {
      need(w, "manage");
      const { agent, key } = reg.createAgent(await readJson(req));
      record(w, "agent.registered", `Registered agent ${agent.name}, responsible person ${agent.ownerName}, Level ${agent.level}.`, { level: agent.level, department: agent.department }, agent);
      return json(res, 201, { agent, key, note: "Copy this key now. It is shown only once." }), true;
    }
    const ag = path.match(/^\/api\/agents\/(agt_[0-9a-f]{20})(?:\/(pause|resume|revoke|rekey|grants))?$/);
    if (ag) {
      const a = agentOr404(ag[1]);
      const sub = ag[2];
      if (method === "GET" && !sub) {
        const usage = db.prepare("SELECT day, requests, tokens FROM usage WHERE agent_id = ? ORDER BY day DESC LIMIT 14").all(a.id);
        return json(res, 200, { agent: a, grants: reg.grants(a.id), tools: reg.tools(), usage, delegations: delegations().filter((d) => d.from === a.name || d.to === a.name) }), true;
      }
      if (method === "PATCH" && !sub) {
        need(w, "manage");
        const n = reg.updateAgent(a, await readJson(req));
        record(w, "agent.changed", `Changed agent ${n.name}: Level ${n.level}, responsible person ${n.ownerName}.`, { level: n.level }, n);
        return json(res, 200, { agent: n }), true;
      }
      if (method === "POST" && (sub === "pause" || sub === "resume" || sub === "revoke")) {
        // The person responsible for an agent may always stop it.
        if (!(auth.can(w.user.role, "manage") || (a.ownerId === w.user.id && sub !== "resume"))) throw new HttpError(403, "Your role does not allow this.", "forbidden");
        const n = reg.setAgentStatus(a, sub === "pause" ? "paused" : sub === "resume" ? "active" : "revoked");
        issue({ kind: `agent.${sub === "pause" ? "paused" : sub === "resume" ? "resumed" : "revoked"}`, decision: "RECORD", reason: `${w.user.name} ${sub === "pause" ? "paused" : sub === "resume" ? "resumed" : "revoked"} ${a.name}.${sub === "revoke" ? " Its key no longer works, its delegations ended, and its waiting actions were cancelled." : ""}`, policy: "lifecycle", actor: actor(w), agent: { id: a.id, name: a.name, owner: a.ownerName } });
        return json(res, 200, { agent: n }), true;
      }
      if (method === "POST" && sub === "rekey") {
        need(w, "manage");
        const key = reg.rekeyAgent(a);
        record(w, "agent.rekeyed", `Gave ${a.name} a new key; the old key stopped working.`, {}, a);
        return json(res, 200, { key, note: "Copy this key now. It is shown only once." }), true;
      }
      if (method === "PUT" && sub === "grants") {
        need(w, "manage");
        const b = await readJson(req);
        const list = reg.setGrant(a, b);
        const g = list.find((x) => x.toolId === b.toolId);
        record(w, "agent.permission", g ? `${a.name} on ${g.tool}: ${g.mode}${g.money ? `, alone up to ₦${g.autoLimit ?? "any"}, one approver up to ₦${g.oneLimit ?? "any"}` : ""}.` : `Removed a tool from ${a.name}.`, { tool: b.toolId, mode: b.mode, autoLimit: g?.autoLimit, oneLimit: g?.oneLimit }, a);
        return json(res, 200, { grants: list }), true;
      }
    }

    // ---------- Ask AI: a signed-in person asks through one of the agents ----------
    if (path === "/api/ask" && method === "POST") {
      const b = await readJson(req, 12 * 1024 * 1024);
      const a = agentOr404(String(b.agentId ?? ""));
      // Only the person responsible for an agent, or an administrator, may speak through it.
      if (a.ownerId !== w.user.id && !auth.can(w.user.role, "manage")) throw new HttpError(403, `Only ${a.ownerName} or an administrator may use ${a.name}.`, "forbidden");
      // Text, and pictures as data addresses. Documents arrive as their text, read in the browser, so ObeyMe can check every word.
      const part = (p: any) => p?.type === "image_url" && /^data:image\/(png|jpeg|webp|gif);base64,/.test(String(p.image_url?.url ?? "")) && String(p.image_url.url).length <= 8_000_000
        ? { type: "image_url", image_url: { url: String(p.image_url.url) } } : { type: "text", text: clean(p?.text, 200_000) };
      const messages = Array.isArray(b.messages) ? b.messages.slice(-40).map((m: any) => ({ role: m?.role === "assistant" ? "assistant" : "user",
        content: Array.isArray(m?.content) ? m.content.slice(0, 12).map(part) : clean(m?.content, 200_000) })) : [];
      const last = messages[messages.length - 1];
      if (!last || (typeof last.content === "string" ? !last.content : !last.content.length)) throw new HttpError(400, "Type a message.", "empty");
      await chatAs(req, res, a, { model: clean(b.model, 60), messages, stream: b.stream === true }, w.user.name);
      return true;
    }

    // ---------- tools ----------
    // ---------- the Vault ----------
    if (path === "/api/vault" && method === "GET") {
      return json(res, 200, { ...vault.stats(), destinations: vault.destinations(), agents: reg.agents().filter((a) => a.status !== "revoked").map((a) => ({ id: a.id, name: a.name, vault: a.vault })) }), true;
    }
    if (path === "/api/vault/try" && method === "POST") {
      need(w, "manage");
      const t = String((await readJson(req)).text ?? "");
      if (!t.trim()) throw new HttpError(400, "Type some text with a BVN, phone number, email or a name from your sensitive list.", "empty");
      const out = vault.tryText(t, sensitiveWords());
      const total = out.found.reduce((s, f) => s + f.count, 0);
      record(w, "vault.try", `Tried the Vault: ${total} identifier${total === 1 ? "" : "s"} replaced with tokens (${out.fresh} new).`, { found: out.found });
      return json(res, 200, out), true;
    }
    if (path === "/api/vault/destinations" && method === "POST") {
      need(w, "manage");
      const b = await readJson(req);
      await guardUrl(String(b.url ?? ""), "Destination address");
      const d = vault.addDestination(b);
      record(w, "vault.destination-added", `Added Vault destination ${d.name} (${reg.LOCATION_TEXT[d.location]}): data sent there is tokenized first.`, { destination: d.id, url: d.url });
      return json(res, 201, { destination: d }), true;
    }
    const vd = path.match(/^\/api\/vault\/destinations\/(vdst_[0-9a-f]{20})$/);
    if (vd && method === "DELETE") {
      need(w, "manage");
      if (!vault.removeDestination(vd[1])) throw new HttpError(404, "No such destination.", "not_found");
      record(w, "vault.destination-removed", "Removed a Vault destination.", { destination: vd[1] });
      return json(res, 200, { ok: true }), true;
    }

    if (path === "/api/tools" && method === "GET") return json(res, 200, { tools: reg.tools() }), true;
    if (path === "/api/tools/practice" && method === "POST") {
      need(w, "manage");
      const t = reg.createPracticeTool();
      record(w, "admin.tool-added", `Added the practice payment tool ${t.name} (it never moves money).`, { tool: t.id });
      return json(res, 201, { tool: t }), true;
    }
    if (path === "/api/tools" && method === "POST") {
      need(w, "manage");
      const tb = await readJson(req);
      await guardUrl(String(tb.url ?? ""), "Tool address");
      const { tool, secret } = reg.createTool(tb);
      record(w, "admin.tool-added", `Added tool ${tool.name}${tool.money ? " (moves money)" : ""}.`, { tool: tool.id, url: tool.url });
      return json(res, 201, { tool, secret, note: "Give this secret to the tool so it can check that calls come from ObeyMe. It is shown only once." }), true;
    }
    const tm = path.match(/^\/api\/tools\/(tol_[0-9a-f]{20})$/);
    if (tm && method === "DELETE") {
      need(w, "manage");
      const t = reg.tool(tm[1]);
      if (!t || !reg.removeTool(t.id)) throw new HttpError(404, "No such tool.", "not_found");
      record(w, "admin.tool-removed", `Removed tool ${t.name}; no agent can use it any more.`);
      return json(res, 200, { ok: true }), true;
    }

    // ---------- actions and approvals ----------
    if (path === "/api/actions" && method === "GET") return json(res, 200, { actions: actionsList(url.searchParams.get("status") || undefined) }), true;
    const ac = path.match(/^\/api\/actions\/(act_[0-9a-f]{20})(?:\/(approve|reject))?$/);
    if (ac) {
      if (method === "GET" && !ac[2]) {
        const v = action(ac[1], auth.can(w.user.role, "approve") || auth.can(w.user.role, "audit"));
        if (!v) throw new HttpError(404, "No such action.", "not_found");
        return json(res, 200, { action: v }), true;
      }
      if (method === "POST" && ac[2]) {
        need(w, "approve");
        const v = await decide(ac[1], w.user, ac[2] === "approve", clean((await readJson(req)).note, 300));
        return json(res, 200, { action: v }), true;
      }
    }

    // ---------- delegations ----------
    if (path === "/api/delegations" && method === "GET") return json(res, 200, { delegations: delegations() }), true;
    const dl = path.match(/^\/api\/delegations\/(dlg_[0-9a-f]{20})\/revoke$/);
    if (dl && method === "POST") {
      need(w, "manage");
      if (!revokeDelegation(dl[1], w.user.name)) throw new HttpError(404, "No active delegation with that id.", "not_found");
      return json(res, 200, { ok: true }), true;
    }

    // ---------- receipts ----------
    if (path === "/api/receipts" && method === "GET") {
      const q = url.searchParams;
      return json(res, 200, { receipts: listReceipts({ agent: q.get("agent") || undefined, kind: q.get("kind") || undefined, decision: q.get("decision") || undefined, before: Number(q.get("before")) || undefined, limit: Number(q.get("limit")) || 50 }), keyId: receiptKeyId() }), true;
    }
    if (path === "/api/receipts/verify" && method === "GET") { need(w, "audit"); return json(res, 200, verifyChain()), true; }
    if (path === "/api/receipts/export" && method === "GET") {
      need(w, "audit");
      record(w, "audit.export", `${w.user.name} exported the receipts.`);
      const body = JSON.stringify(exportAll(), null, 1);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="obeyme-receipts-${now().slice(0, 10)}.json"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(body);
      return true;
    }
    const rc = path.match(/^\/api\/receipts\/(rcp_[0-9a-f]{20})$/);
    if (rc && method === "GET") {
      const r = getReceipt(rc[1]);
      if (!r) throw new HttpError(404, "No such receipt.", "not_found");
      let stored: unknown = null;
      if (auth.can(w.user.role, "audit")) {
        const p = db.prepare("SELECT sealed FROM prompts WHERE receipt_id = ?").get(r.id) as any;
        if (p) stored = JSON.parse(open(p.sealed, `prompt:${r.id}`));
      }
      return json(res, 200, { receipt: r, stored }), true;
    }

    // ---------- the Readiness Check ----------
    if (path === "/api/readiness" && method === "GET") {
      if (!auth.can(w.user.role, "manage") && !auth.can(w.user.role, "audit")) throw new HttpError(403, "Your role does not allow this.", "forbidden");
      return json(res, 200, { ...readiness.report(), version: VERSION }), true;
    }
    // ---------- the Data Residency Report ----------
    if (path === "/api/residency" && (method === "GET" || method === "POST")) {
      if (!auth.can(w.user.role, "manage") && !auth.can(w.user.role, "audit")) throw new HttpError(403, "Your role does not allow this.", "forbidden");
      const b = method === "POST" ? await readJson(req) : {};
      const from = String(b.from ?? url.searchParams.get("from") ?? "") || null, to = String(b.to ?? url.searchParams.get("to") ?? "") || null;
      try {
        const r = method === "POST" ? residency.sign(from, to, { id: w.user.id, email: w.user.email, name: w.user.name }) : residency.report(from, to);
        return json(res, 200, { ...r, version: VERSION }), true;
      } catch (e: any) {
        if (e?.code === "bad_period") throw new HttpError(400, e.message, "bad_period");
        throw e;
      }
    }
    if (path === "/api/readiness/scan" && method === "POST") {
      need(w, "manage");
      const b = await readJson(req, 20 * 1024 * 1024);
      const text = String(b.log ?? "");
      if (text.trim().length < 10) throw new HttpError(400, "Paste or upload a proxy or DNS log.", "no_log");
      const result = readiness.scanLog(text);
      readiness.saveScan(result, w.user.name);
      record(w, "readiness.scan", `${w.user.name} checked ${result.lines} log lines: ${result.services.length ? result.services.map((s) => `${s.service} ${s.requests}`).join(", ") : "no AI services found"}. The log itself was not kept.`, { lines: result.lines, matched: result.matched, services: result.services.map((s) => ({ service: s.service, requests: s.requests, sources: s.sources })) });
      return json(res, 200, { ...readiness.report(), version: VERSION }), true;
    }

    // ---------- backups ----------
    if (path === "/api/backups" && method === "GET") { need(w, "manage"); return json(res, 200, { backups: backup.list(), hours: Number(process.env.OBEYME_BACKUP_HOURS ?? 24) }), true; }
    if (path === "/api/backups" && method === "POST") { need(w, "manage"); return json(res, 201, { backup: backup.make(w.user.name) }), true; }
    const bk = path.match(/^\/api\/backups\/([A-Za-z0-9.-]+)$/);
    if (bk && method === "GET") {
      need(w, "manage");
      const file = backup.path(bk[1]);
      if (!file) throw new HttpError(404, "No such backup.", "not_found");
      record(w, "backup.downloaded", `${w.user.name} downloaded backup ${bk[1]}.`);
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${bk[1]}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(readFileSync(file));
      return true;
    }

    // ---------- kill switch and settings ----------
    if (path === "/api/kill" && method === "POST") {
      need(w, "manage");
      const b = await readJson(req);
      const on = !!b.on, reason = clean(b.reason, 300);
      if (on && reason.length < 3) throw new HttpError(400, "Say why you are stopping all AI activity.", "reason_needed");
      setSetting("kill_switch", on ? { on: true, by: w.user.name, at: now(), reason } : { on: false });
      issue({ kind: on ? "kill.on" : "kill.off", decision: "RECORD", reason: on ? `${w.user.name} stopped all AI activity: ${reason}` : `${w.user.name} allowed AI activity again.`, policy: "kill-switch", actor: actor(w) });
      return json(res, 200, { kill: killed() }), true;
    }
    if (path === "/api/licence/check" && method === "POST") {
      need(w, "manage");
      if (!licence.enabled()) throw new HttpError(400, "This ObeyMe is not linked to a licence console.", "no_licence");
      await licence.checkIn();
      return json(res, 200, { licence: { enabled: true, state: licence.state(), suspended: licence.suspended().on } }), true;
    }
    if (path === "/api/settings" && method === "GET") return json(res, 200, { logging: setting("logging", "hash"), delegation: setting("delegation_on", true), unreadable: setting("unreadable", "level3"), rulesPack: packs.current().id, sensitiveWords: auth.can(w.user.role, "manage") ? sensitiveWords() : [], keyFromEnv: masterFromEnv(), shield: { connected: shield.connected(), target: shield.target() }, licence: { enabled: licence.enabled(), target: licence.target() } }), true;
    if (path === "/api/settings" && method === "PUT") {
      need(w, "manage");
      const b = await readJson(req);
      if (b.logging !== undefined) {
        if (!["none", "hash", "redacted"].includes(b.logging)) throw new HttpError(400, "Choose what to keep of prompts and answers.", "bad_logging");
        setSetting("logging", b.logging);
      }
      if (b.delegation !== undefined) setSetting("delegation_on", !!b.delegation);
      if (b.sensitiveWords !== undefined) {
        // The organisation's own sensitive names: customers, companies, projects, people. Sealed with the master key; receipts only ever count them.
        if (!Array.isArray(b.sensitiveWords) || b.sensitiveWords.length > 1000) throw new HttpError(400, "Up to 1,000 sensitive names.", "bad_words");
        const seen = new Set<string>();
        const list = b.sensitiveWords.map((x: any) => ({ term: clean(x?.term, 80), tag: clean(x?.tag, 20).toLowerCase().replace(/[^a-z]/g, "") || "name" }))
          .filter((x: any) => x.term.length >= 2 && !seen.has(x.term.toLowerCase()) && seen.add(x.term.toLowerCase()));
        setSetting("sensitive_words", { sealed: seal(JSON.stringify(list), "sensitive_words") });
      }
      if (b.unreadable !== undefined) {
        if (!["level3", "agent"].includes(b.unreadable)) throw new HttpError(400, "Choose how to treat pictures and scanned files.", "bad_unreadable");
        setSetting("unreadable", b.unreadable);
      }
      if (b.rulesPack !== undefined) {
        // The country whose data rules ObeyMe applies. Stored locations and receipts do not change; only the words and the rules each finding points to.
        if (!packs.PACK_IDS.includes(b.rulesPack)) throw new HttpError(400, "Choose which country's rules to follow.", "bad_rules_pack");
        const before = packs.current().id;
        setSetting("rules_pack", b.rulesPack);
        if (before !== b.rulesPack) record(w, "admin.rules-pack", `Country rules changed from ${packs.PACKS[before].label} to ${packs.PACKS[b.rulesPack as packs.Pack["id"]].label}.`, { from: before, to: b.rulesPack });
      }
      record(w, "admin.settings", `Settings changed: prompts kept as ${setting("logging", "hash")}, delegation ${setting("delegation_on", true) ? "on" : "off"}, pictures and scanned files treated as ${setting("unreadable", "level3") === "agent" ? "the agent's own level" : "Level 3"}, ${sensitiveWords().length} sensitive names listed.`);
      return json(res, 200, { ok: true }), true;
    }

    // ---------- company sign-in ----------
    if (path === "/api/sso/config" && method === "GET") { need(w, "manage"); return json(res, 200, sso.publicConfig(req.headers.host)), true; }
    if (path === "/api/sso/config" && method === "PUT") {
      need(w, "members");
      const sb = await readJson(req);
      await guardUrl(String(sb.issuer ?? ""), "Company login address");
      const c = sso.save(sb, w.user);
      record(w, "admin.sso-configured", `${w.user.name} set company sign-in to ${c.issuer} for ${c.domains.join(", ")}; new people ${c.autoJoin ? `join as ${c.autoJoin}` : "need an invitation"}${c.ssoOnly ? "; passwords off except for owners" : ""}${c.trustMfa ? "; the company's two-step login is trusted" : ""}.`, { issuer: c.issuer, domains: c.domains, autoJoin: c.autoJoin, ssoOnly: c.ssoOnly, trustMfa: c.trustMfa });
      return json(res, 200, sso.publicConfig(req.headers.host)), true;
    }
    if (path === "/api/sso/config" && method === "DELETE") {
      need(w, "members");
      sso.remove();
      record(w, "admin.sso-removed", `${w.user.name} turned off company sign-in; people use their ObeyMe password again.`);
      return json(res, 200, sso.publicConfig(req.headers.host)), true;
    }
    if (path === "/api/sso/test" && method === "POST") { need(w, "members"); return json(res, 200, await sso.test((await readJson(req)).issuer)), true; }

    // ---------- members ----------
    if (path === "/api/members" && method === "GET") { need(w, "members"); return json(res, 200, { members: auth.users().map(reg.publicUser), invites: auth.invites(), requests: auth.joinRequests(), roles: auth.ROLE_TEXT }), true; }
    const jr = path.match(/^\/api\/members\/requests\/(req_[0-9a-f]{20})$/);
    if (jr && method === "POST") {
      need(w, "members");
      const accept = !!(await readJson(req)).accept;
      const r = auth.decideJoin(jr[1], accept, w.user);
      record(w, accept ? "admin.join-accepted" : "admin.join-declined", `${w.user.name} ${accept ? "accepted" : "declined"} ${r.request.name} (${r.request.email})${accept ? " as a viewer" : ""}.`);
      return json(res, 200, { ok: true, member: r.user ? reg.publicUser(r.user) : null }), true;
    }
    if (path === "/api/members/invite" && method === "POST") {
      need(w, "members");
      const b = await readJson(req);
      const t = auth.invite(String(b.email ?? ""), String(b.name ?? ""), b.role, w.user);
      record(w, "admin.invited", `${w.user.name} invited ${clean(b.email, 254)} as ${b.role}.`);
      return json(res, 201, { link: `/#invite=${t.token}`, code: t.code, note: "Send the person the link and the 6-digit code. They open the link (or tap \"Join your company\" on the sign-in page), enter their email and the code, and join. It works once, for 72 hours; five wrong codes cancel it." }), true;
    }
    if (path === "/api/company" && method === "GET") { need(w, "members"); return json(res, 200, { company: auth.org(), keys: auth.companyKeys() }), true; }
    if (path === "/api/company" && method === "PUT") {
      need(w, "members");
      if (w.user.role !== "owner") throw new HttpError(403, "Only an owner can change the company's details.", "forbidden");
      const b = await readJson(req);
      const first = !auth.org();
      const o = auth.setOrg(String(b.name ?? ""), String(b.email ?? ""));
      record(w, "admin.company-changed", `${w.user.name} set the company to ${o.name} (${o.email}).`);
      // A company registered after the owner (installations from before 0.6) gets its two keys now.
      const keys = first && !auth.hasUnusedKeys() ? auth.newCompanyKeys(w.user) : null;
      if (keys) record(w, "admin.company-keys", `${w.user.name} registered the company and ${keys.length} company keys were made.`);
      return json(res, 200, { company: o, companyKeys: keys }), true;
    }
    if (path === "/api/company/keys" && method === "POST") {
      need(w, "members");
      const keys = auth.newCompanyKeys(w.user);
      record(w, "admin.company-keys", `${w.user.name} made ${keys.length} new company keys; every older unused key stopped working.`);
      return json(res, 201, { keys }), true;
    }
    const ck = path.match(/^\/api\/company\/keys\/(key_[0-9a-f]{20})$/);
    if (ck && method === "DELETE") {
      need(w, "members");
      auth.revokeCompanyKey(ck[1]);
      record(w, "admin.company-key-revoked", `${w.user.name} switched off a company key.`);
      return json(res, 200, { ok: true }), true;
    }
    const rs = path.match(/^\/api\/members\/(usr_[0-9a-f]{20})\/reset$/);
    if (rs && method === "POST") {
      need(w, "members");
      const u = auth.userById(rs[1]);
      if (!u) throw new HttpError(404, "No such member.", "not_found");
      const t = auth.resetLink(u, w.user);
      record(w, "admin.reset-link", `${w.user.name} made a password reset link for ${u.name}.`);
      return json(res, 201, { link: `/#reset=${t}`, note: "Send this link only to the person. It works once, for 24 hours, and still needs their authenticator code." }), true;
    }
    const mb = path.match(/^\/api\/members\/(usr_[0-9a-f]{20})$/);
    if (mb && method === "PATCH") {
      need(w, "members");
      const u = auth.userById(mb[1]);
      if (!u) throw new HttpError(404, "No such member.", "not_found");
      const b = await readJson(req);
      if (u.id === w.user.id) throw new HttpError(400, "You cannot change your own role or access.", "self");
      if ((u.role === "owner" || b.role === "owner") && w.user.role !== "owner") throw new HttpError(403, "Only an owner can change an owner.", "forbidden");
      if (b.role !== undefined && !auth.ROLES.includes(b.role)) throw new HttpError(400, "Choose a role.", "bad_role");
      const owners = auth.users().filter((x) => x.role === "owner" && !x.disabled && x.id !== u.id).length;
      if (u.role === "owner" && (b.role && b.role !== "owner" || b.disabled) && owners < 1) throw new HttpError(400, "There must always be at least one owner.", "last_owner");
      if (b.role) db.prepare("UPDATE users SET role = ? WHERE id = ?").run(b.role, u.id);
      if (b.disabled !== undefined) { db.prepare("UPDATE users SET disabled = ? WHERE id = ?").run(b.disabled ? 1 : 0, u.id); if (b.disabled) auth.endAllSessions(u.id); }
      record(w, "admin.member-changed", `${w.user.name} changed ${u.name}: ${b.role ? `role ${b.role}` : ""}${b.disabled !== undefined ? (b.disabled ? " access removed" : " access restored") : ""}.`);
      return json(res, 200, { member: reg.publicUser(auth.userById(u.id)!) }), true;
    }
    throw new HttpError(404, "Not found.", "not_found");
  } catch (e) {
    if (e instanceof HttpError) return json(res, e.status, { error: e.message, code: e.code }, e.code === "too_large" ? { Connection: "close" } : {}), true;
    console.error("api:", e);
    return json(res, 500, { error: "Something went wrong. It was recorded on the server.", code: "internal" }), true;
  }
}

/**
 * People and sign-in.
 *
 * - The first account (the owner) can only be created with the one-time setup
 *   code printed when the server starts with no accounts, or set in
 *   OBEYME_SETUP_CODE. Nobody who merely reaches the page can claim it.
 * - Everyone else joins by an invitation (a link and a short code), or asks to
 *   join with their work email and a single-use company key, which an owner or
 *   admin accepts or declines. Accepted people start as viewers.
 * - Two-step login (an authenticator app) is required for everyone. Until it is
 *   set up, a session can do nothing except set it up.
 * - Sessions last 12 hours, are stored as hashes, and use a SameSite=Strict,
 *   HttpOnly cookie.
 */
import { allowOneMore } from "./quota.ts";
import { randomBytes } from "node:crypto";
import { db, now, setting, setSetting, HOSTED, lookup, spaceId } from "./db.ts";
import { hashPassword, checkPassword, passwordUpgradeDue, sha256, token, id as newId, seal, open, sameText } from "./crypto.ts";
import { newTotpSecret, verifyCode, otpauthUri, newRecoveryCodes, hashRecovery } from "./totp.ts";
import { HttpError } from "./http.ts";
import { count as passkeyCount } from "./passkeys.ts";

export type Role = "owner" | "admin" | "approver" | "auditor" | "viewer";
export const ROLES: Role[] = ["owner", "admin", "approver", "auditor", "viewer"];
export type Perm = "view" | "approve" | "audit" | "manage" | "members";
const PERMS: Record<Role, Perm[]> = {
  owner: ["view", "approve", "audit", "manage", "members"],
  admin: ["view", "approve", "audit", "manage", "members"],
  approver: ["view", "approve"],
  auditor: ["view", "audit"],
  viewer: ["view"],
};
export const can = (role: Role, p: Perm) => PERMS[role].includes(p);
export const ROLE_TEXT: Record<Role, string> = {
  owner: "Everything, including other owners",
  admin: "Manage agents, AI providers, tools, members and settings; approve actions",
  approver: "Approve or reject agent actions that need a person",
  auditor: "Read everything and export receipts; change nothing",
  viewer: "Read everything; change nothing",
};

export interface User { id: string; email: string; name: string; role: Role; twoStep: boolean; disabled: boolean; createdAt: string; lastLoginAt: string | null; company: boolean; password: boolean }
const toUser = (r: any): User => ({ id: r.id, email: r.email, name: r.name, role: r.role, twoStep: !!r.totp_secret, disabled: !!r.disabled, createdAt: r.created_at, lastLoginAt: r.last_login_at, company: !!r.sso_iss, password: !!r.pass_hash });
export const userById = (uid: string): User | null => { const r = db.prepare("SELECT * FROM users WHERE id = ?").get(uid); return r ? toUser(r) : null; };
export const users = (): User[] => (db.prepare("SELECT * FROM users ORDER BY created_at").all() as any[]).map(toUser);
const count = () => (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;

/** Hosted: an email belongs to one company only, so sign-in can find it. */
export const elsewhere = (email: string) => { if (!HOSTED) return false; const sp = lookup("email", email); return !!sp && sp !== spaceId(); };
export const validEmail = (e: string) => /^[^\s@<>()"']{1,64}@[^\s@<>()"']{1,190}\.[a-z]{2,}$/i.test(e);
export function checkNewPassword(p: unknown): string {
  const s = String(p ?? "");
  if (s.length < 12 || s.length > 200) throw new HttpError(400, "Use a password of at least 12 characters.", "weak_password");
  return s;
}

/** The one-time code that allows the first account. */
export function setupCode(): string | null {
  if (count() > 0) return null;
  const env = (process.env.OBEYME_SETUP_CODE ?? "").trim();
  if (env) return env;
  let c = setting<string | null>("setup_code", null);
  if (!c) { c = randomBytes(9).toString("base64url"); setSetting("setup_code", c); }
  return c;
}
export const needsSetup = () => count() === 0;

export function createOwner(code: string, email: string, name: string, password: string): User {
  const want = setupCode();
  if (!want) throw new HttpError(409, "This installation already has an owner.", "already_set_up");
  if (!sameText(String(code).trim(), want)) throw new HttpError(403, "That setup code is not right. It is printed when the server starts.", "bad_setup_code");
  return insertUser(email, name, "owner", password);
}

function insertUser(email: string, name: string, role: Role, password: string): User {
  const e = email.trim().toLowerCase();
  if (!validEmail(e)) throw new HttpError(400, "Enter a valid email address.", "bad_email");
  const n = name.trim().slice(0, 80);
  if (n.length < 2) throw new HttpError(400, "Enter a name.", "bad_name");
  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(e) || elsewhere(e)) throw new HttpError(409, "There is already an account with that email.", "exists");
  const uid = newId("usr");
  db.prepare("INSERT INTO users (id, email, name, role, pass_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(uid, e, n, role, hashPassword(checkNewPassword(password)), now());
  return userById(uid)!;
}

// ---- sessions ----
// A session ends after 12 hours, or sooner after OBEYME_IDLE_MINUTES (default 30) without activity.
const SESSION_MS = 12 * 3600_000;
export const IDLE_MINUTES = Math.max(0.05, Number(process.env.OBEYME_IDLE_MINUTES) || 30);
const IDLE_MS = IDLE_MINUTES * 60_000;
export function startSession(uid: string, ip: string, twoStep: boolean): string {
  const t = token("oms_");
  db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, ip, two_step) VALUES (?, ?, ?, ?, ?, ?)").run(sha256(t), uid, now(), new Date(Date.now() + SESSION_MS).toISOString(), ip, twoStep ? 1 : 0);
  db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(now(), uid);
  return t;
}
export const SESSION_SECONDS = SESSION_MS / 1000;
export function session(t: string | undefined): { user: User; twoStep: boolean; tokenHash: string } | null {
  if (!t || !/^oms_[A-Za-z0-9_-]{43}$/.test(t)) return null;
  const h = sha256(t);
  const r = db.prepare("SELECT * FROM sessions WHERE token_hash = ?").get(h) as any;
  if (!r) return null;
  const seen = Date.parse(r.last_seen_at || r.created_at);
  if (Date.parse(r.expires_at) < Date.now() || Date.now() - seen > IDLE_MS) { db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(h); return null; }
  if (Date.now() - seen > 30_000) db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?").run(now(), h);
  const u = userById(r.user_id);
  if (!u || u.disabled) return null;
  return { user: u, twoStep: !!r.two_step, tokenHash: h };
}
export const endSession = (tokenHash: string) => db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
export const endAllSessions = (uid: string) => db.prepare("DELETE FROM sessions WHERE user_id = ?").run(uid);

// ---- locking out password guessing ----
// After OBEYME_LOCK_AFTER (default 3) wrong passwords or codes for one email, sign-in for
// that email is locked for OBEYME_LOCK_MINUTES (default 15), whether or not the email exists
// (so a lock reveals nothing). The way back in is a password reset: the person's authenticator
// and a recovery code, or a reset link from an owner or admin. A reset lifts the lock.
// A lock is not permanent on purpose: otherwise anyone could lock anyone out for good.
export const LOCK_AFTER = Math.max(1, Number(process.env.OBEYME_LOCK_AFTER) || 3);
export const LOCK_MINUTES = Math.max(1, Number(process.env.OBEYME_LOCK_MINUTES) || 15);
const fails = new Map<string, { n: number; until: number }>();
const lockKey = (kind: string, email: string) => `${kind}:${String(email ?? "").trim().toLowerCase()}`;
export function lockedFor(kind: string, email: string): number {
  const f = fails.get(lockKey(kind, email));
  if (!f || f.until <= Date.now()) return 0;
  return Math.ceil((f.until - Date.now()) / 60_000);
}
/** Counts a wrong attempt; returns the minutes locked if this one locked it. */
export function noteFail(kind: string, email: string): number {
  const k = lockKey(kind, email);
  const f = fails.get(k);
  const n = (f && f.until === 0 ? f.n : 0) + 1;
  if (n >= LOCK_AFTER) { fails.set(k, { n: 0, until: Date.now() + LOCK_MINUTES * 60_000 }); return LOCK_MINUTES; }
  fails.set(k, { n, until: 0 });
  if (fails.size > 50_000) fails.clear();
  return 0;
}
export const clearFails = (kind: string, email: string) => fails.delete(lockKey(kind, email));
export const lockedError = (minutes: number) => new HttpError(423, `Too many wrong attempts, so sign-in for this email is locked for ${minutes} minute${minutes === 1 ? "" : "s"}. To get in now, reset your password with your authenticator code and a recovery code, or ask your company's owner or admin for a reset link.`, "locked");

/** Password, then the authenticator code (or a recovery code), or a passkey (`passkey` checks one for this person). */
export function login(email: string, password: string, code: string, ip: string, passkey?: (userId: string) => boolean): { token: string; user: User; twoStep: boolean } {
  const r = db.prepare("SELECT * FROM users WHERE email = ?").get(String(email).trim().toLowerCase()) as any;
  const ok = checkPassword(String(password), r?.pass_hash ?? null);
  if (!r || !ok || r.disabled) throw new HttpError(401, "Email or password is not right.", "bad_login");
  // Older scrypt hash: replace it with Argon2id now that the password is known.
  if (passwordUpgradeDue(r.pass_hash)) { try { db.prepare("UPDATE users SET pass_hash = ? WHERE id = ? AND pass_hash = ?").run(hashPassword(String(password)), r.id, r.pass_hash); } catch { /* best effort */ } }
  // With company sign-in required, only owners keep a password, as the way in if the company login fails.
  if (setting<any>("sso", null)?.ssoOnly && r.role !== "owner") throw new HttpError(403, "Your organisation signs in with its company login. Use the company sign-in button.", "sso_only");
  const keys = passkeyCount(r.id);
  if (!r.totp_secret && !keys) return { token: startSession(r.id, ip, false), user: toUser(r), twoStep: false };
  // A passkey (fingerprint, face or PIN) is the second step.
  if (passkey && keys) {
    if (!passkey(r.id)) throw new HttpError(401, "That passkey did not work for this account.", "bad_passkey");
    return { token: startSession(r.id, ip, true), user: toUser(r), twoStep: true };
  }
  if (!r.totp_secret) throw new HttpError(401, "Confirm it is you with your passkey: your fingerprint, face or device PIN.", "passkey_needed");
  if (!String(code ?? "").trim() && keys) throw new HttpError(401, "Enter the 6-digit code from your authenticator app, or use your passkey.", "code_needed");
  checkSecondFactor(r, String(code ?? ""));
  return { token: startSession(r.id, ip, true), user: toUser(r), twoStep: true };
}

/** Checks an authenticator code or a recovery code, so it can never be used twice. */
function checkSecondFactor(r: any, code: string): void {
  const c = code.trim();
  if (!c) throw new HttpError(401, "Enter the 6-digit code from your authenticator app.", "code_needed");
  if (/^\d{6}$/.test(c)) {
    const step = verifyCode(open(r.totp_secret, `totp:${r.id}`), c, r.totp_last_step);
    if (step === null) throw new HttpError(401, "That code is not right, or was already used.", "bad_code");
    db.prepare("UPDATE users SET totp_last_step = ? WHERE id = ?").run(step, r.id);
  } else {
    const list: string[] = JSON.parse(r.recovery);
    const h = hashRecovery(c);
    if (!list.includes(h)) throw new HttpError(401, "That code is not right, or was already used.", "bad_code");
    db.prepare("UPDATE users SET recovery = ? WHERE id = ?").run(JSON.stringify(list.filter((x) => x !== h)), r.id);
  }
}

/** After company sign-in: the person's ObeyMe code completes the session. */
export function verifySecondStep(u: User, code: string, tokenHash: string): void {
  const r = db.prepare("SELECT * FROM users WHERE id = ?").get(u.id) as any;
  if (!r?.totp_secret) throw new HttpError(400, "Set up two-step login first.", "no_two_step");
  // 400, not 401: the person is signed in, only the code is wrong (401 would send the dashboard back to the sign-in page).
  try { checkSecondFactor(r, code); } catch (e) { if (e instanceof HttpError) throw new HttpError(400, e.message, e.code); throw e; }
  db.prepare("UPDATE sessions SET two_step = 1 WHERE token_hash = ?").run(tokenHash);
}

// ---- people who sign in with their company login ----
export function userBySso(iss: string, sub: string): User | null {
  const r = db.prepare("SELECT * FROM users WHERE sso_iss = ? AND sso_sub = ?").get(iss, sub);
  return r ? toUser(r) : null;
}
export function userByEmail(email: string): User | null {
  const r = db.prepare("SELECT * FROM users WHERE email = ?").get(email.toLowerCase());
  return r ? toUser(r) : null;
}
export const linkSso = (uid: string, iss: string, sub: string) => db.prepare("UPDATE users SET sso_iss = ?, sso_sub = ? WHERE id = ?").run(iss, sub, uid);
/** A person created by company sign-in has no ObeyMe password. */
export function createSsoUser(email: string, name: string, role: Role, iss: string, sub: string): User {
  const e = email.trim().toLowerCase();
  if (!validEmail(e)) throw new HttpError(400, "The company login did not give a valid email address.", "bad_email");
  const uid = newId("usr");
  db.prepare("INSERT INTO users (id, email, name, role, pass_hash, created_at, sso_iss, sso_sub) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)").run(uid, e, clip(name, 80) || e.split("@")[0], role, now(), iss, sub);
  return userById(uid)!;
}
/** An invitation for this email, used up when the person joins by company sign-in. */
export function takeInvite(email: string): Role | null {
  const r = db.prepare("SELECT * FROM invites WHERE email = ? AND expires_at > ?").get(email.toLowerCase(), now()) as any;
  if (!r) return null;
  db.prepare("DELETE FROM invites WHERE token_hash = ?").run(r.token_hash);
  return r.role;
}

/** Changes the password after checking the current one; other sessions end. */
export function changePassword(u: User, current: string, next: string, keepTokenHash: string): void {
  const r = db.prepare("SELECT pass_hash FROM users WHERE id = ?").get(u.id) as any;
  if (!r?.pass_hash) throw new HttpError(400, "You sign in with your company login, so you have no ObeyMe password to change.", "no_password");
  if (!checkPassword(current, r?.pass_hash ?? null)) throw new HttpError(400, "Your current password is not right.", "bad_password");
  if (current === next) throw new HttpError(400, "Choose a new password, different from the current one.", "same_password");
  db.prepare("UPDATE users SET pass_hash = ? WHERE id = ?").run(hashPassword(checkNewPassword(next)), u.id);
  db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?").run(u.id, keepTokenHash);
}

// ---- two-step login ----
export function startTwoStep(u: User): { secret: string; uri: string } {
  if (u.twoStep) throw new HttpError(400, "Two-step login is already on for you.", "already_on");
  const secret = newTotpSecret();
  setSetting(`pending_totp:${u.id}`, seal(secret, `pending:${u.id}`));
  return { secret, uri: otpauthUri(secret, u.email) };
}
export function confirmTwoStep(u: User, code: string, tokenHash: string): string[] {
  const sealed = setting<string | null>(`pending_totp:${u.id}`, null);
  if (!sealed) throw new HttpError(400, "Start the setup again.", "no_setup");
  const secret = open(sealed, `pending:${u.id}`);
  const step = verifyCode(secret, String(code), 0);
  if (step === null) throw new HttpError(400, "That code is not right. Check the time on your phone and try the newest code.", "bad_code");
  const { codes, hashes } = newRecoveryCodes();
  db.prepare("UPDATE users SET totp_secret = ?, totp_last_step = ?, recovery = ? WHERE id = ?").run(seal(secret, `totp:${u.id}`), step, JSON.stringify(hashes), u.id);
  db.prepare("DELETE FROM settings WHERE key = ?").run(`pending_totp:${u.id}`);
  db.prepare("UPDATE sessions SET two_step = 1 WHERE token_hash = ?").run(tokenHash);
  return codes;
}

// ---- invitations ----
// An invitation is a link plus a 6-digit code. The person opens the link (or
// goes to "Join your company"), enters their email and the code, chooses a
// password and joins with the invited role. Five wrong codes end the invitation.
export function invite(email: string, name: string, role: Role, by: User): { token: string; code: string } {
  const e = email.trim().toLowerCase();
  if (!validEmail(e)) throw new HttpError(400, "Enter a valid email address.", "bad_email");
  if (!ROLES.includes(role)) throw new HttpError(400, "Choose a role.", "bad_role");
  if (role === "owner" && by.role !== "owner") throw new HttpError(403, "Only an owner can invite another owner.", "forbidden");
  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(e)) throw new HttpError(409, "That person already has an account.", "exists");
  if (elsewhere(e)) throw new HttpError(409, "That email already has an ObeyMe account with another company.", "exists");
  allowOneMore("people");
  const t = token("omi_", 24);
  const code = String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, "0");
  db.prepare("DELETE FROM invites WHERE email = ?").run(e);
  db.prepare("INSERT INTO invites (token_hash, email, name, role, created_by, expires_at, code_hash) VALUES (?, ?, ?, ?, ?, ?, ?)").run(sha256(t), e, clip(name, 80), role, by.id, new Date(Date.now() + 72 * 3600_000).toISOString(), sha256(normCode(code)));
  return { token: t, code };
}
const clip = (s: string, n: number) => String(s ?? "").trim().slice(0, n);
const MAX_TRIES = 5;
/** Accepts an invitation by its link (token) or, without the link, by the invited email. Both need the code. */
export function acceptInvite(t: string, email: string, code: string, password: string, ip: string, name = ""): { token: string; user: User } {
  const e = String(email ?? "").trim().toLowerCase();
  const wrong = () => new HttpError(403, "That email or invitation code is not right. Check the message your company sent you.", "bad_invite_code");
  const r = (t ? db.prepare("SELECT * FROM invites WHERE token_hash = ?").get(sha256(String(t))) : db.prepare("SELECT * FROM invites WHERE email = ?").get(e)) as any;
  if (t && (!r || Date.parse(r.expires_at) < Date.now())) throw new HttpError(404, "This invitation is not valid any more. Ask for a new one.", "bad_invite");
  if (!r || Date.parse(r.expires_at) < Date.now()) throw wrong();
  if (setting<any>("sso", null)?.ssoOnly && r.role !== "owner") throw new HttpError(403, "Your organisation signs in with its company login. Use the company sign-in button to join.", "sso_only");
  const okCode = !!r.code_hash && sameText(sha256(normCode(code)), r.code_hash);
  if (e !== r.email || !okCode) {
    if (e === r.email) {
      const tries = (r.tries ?? 0) + 1;
      if (tries >= MAX_TRIES) { db.prepare("DELETE FROM invites WHERE token_hash = ?").run(r.token_hash); throw new HttpError(403, "Too many wrong codes, so this invitation was cancelled. Ask your company for a new one.", "invite_cancelled"); }
      db.prepare("UPDATE invites SET tries = ? WHERE token_hash = ?").run(tries, r.token_hash);
    }
    throw wrong();
  }
  const u = insertUser(r.email, clip(name, 80).length >= 2 ? clip(name, 80) : r.name || r.email.split("@")[0], r.role, password);
  db.prepare("DELETE FROM invites WHERE token_hash = ?").run(r.token_hash);
  return { token: startSession(u.id, ip, false), user: u };
}
export const invites = () => db.prepare("SELECT email, name, role, expires_at FROM invites WHERE expires_at > ? ORDER BY expires_at DESC").all(now()) as any[];

// ---- the organisation, company keys and join requests ----
// A company registers once (its name and business email) and gets two long
// company keys. A member of staff who has a key asks to join with their own
// work email; the key is used up at once, and an owner or admin accepts or
// declines the request. Accepted people start as viewers; an admin gives them
// the role they need. With no keys left, people are invited instead.
const PUBLIC_MAIL = new Set(["gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "yandex.com", "mail.com", "gmx.com", "zoho.com"]);
export interface Org { name: string; email: string; domain: string | null; createdAt: string }
export const org = (): Org | null => setting<Org | null>("org", null);
export function setOrg(name: string, email: string): Org {
  const n = clip(name, 120);
  const e = String(email ?? "").trim().toLowerCase();
  if (n.length < 2) throw new HttpError(400, "Enter your company's name.", "bad_company");
  if (!validEmail(e)) throw new HttpError(400, "Enter your company's business email.", "bad_company_email");
  const d = e.split("@")[1];
  const o: Org = { name: n, email: e, domain: PUBLIC_MAIL.has(d) ? null : d, createdAt: now() };
  setSetting("org", o);
  return o;
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I, so codes can be read aloud
const randomCode = (n: number) => { const b = randomBytes(n); let s = ""; for (let i = 0; i < n; i++) s += ALPHABET[b[i] % 32]; return s; };
const normCode = (k: string) => String(k ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

interface StoredKey { id: string; hash: string; ends: string; createdAt: string; createdBy: string; revoked: boolean; usedAt: string | null; usedBy: string | null }
/** 25 random characters (about 125 bits): far too many to guess. */
function newKey(): string { const s = randomCode(25); return `OBEY-${s.slice(0, 5)}-${s.slice(5, 10)}-${s.slice(10, 15)}-${s.slice(15, 20)}-${s.slice(20, 25)}`; }
const storedKeys = (): StoredKey[] => setting<StoredKey[]>("company_keys", []);
/** Two new company keys; every older unused key stops working. Shown once, never stored in the clear. */
export function newCompanyKeys(by: User, n = 2): string[] {
  const keys = Array.from({ length: n }, newKey);
  const old = storedKeys().map((k) => (k.usedAt ? k : { ...k, revoked: true }));
  const fresh = keys.map((k) => ({ id: newId("key"), hash: sha256(normCode(k)), ends: k.slice(-5), createdAt: now(), createdBy: by.name, revoked: false, usedAt: null, usedBy: null }));
  setSetting("company_keys", [...fresh, ...old].slice(0, 40));
  return keys;
}
/** The current keys (unused or used), never their values. */
export const hasUnusedKeys = () => storedKeys().some((k) => !k.revoked && !k.usedAt);
export const companyKeys = () => storedKeys().filter((k) => !k.revoked).slice(0, 10).map(({ hash, ...k }) => k);
export function revokeCompanyKey(keyId: string): void {
  const list = storedKeys();
  const k = list.find((x) => x.id === keyId && !x.revoked && !x.usedAt);
  if (!k) throw new HttpError(404, "No such unused key.", "not_found");
  k.revoked = true;
  setSetting("company_keys", list);
}

interface JoinRequest { id: string; email: string; name: string; passHash: string; keyEnds: string; at: string; status: "pending" | "accepted" | "declined"; tokenHash: string; decidedBy: string | null; decidedAt: string | null; claimed: boolean; userId: string | null }
const requests = (): JoinRequest[] => setting<JoinRequest[]>("join_requests", []);
const saveRequests = (l: JoinRequest[]) => setSetting("join_requests", l.slice(0, 200));
export const joinRequests = () => requests().filter((r) => r.status === "pending").map(({ passHash, tokenHash, ...r }) => r);
export const pendingRequests = () => requests().filter((r) => r.status === "pending").length;

/** A member of staff asks to join with their work email and a company key. The key is used up at once. */
export function requestToJoin(email: string, name: string, password: string, key: string): { token: string; request: { id: string; email: string } } {
  const o = org();
  if (!o) throw new HttpError(400, "This company has not been registered yet.", "no_company");
  if (setting<any>("sso", null)?.ssoOnly) throw new HttpError(403, "Your organisation signs in with its company login. Use the company sign-in button.", "sso_only");
  const e = String(email ?? "").trim().toLowerCase();
  if (!validEmail(e)) throw new HttpError(400, "Enter a valid email address.", "bad_email");
  if (o.domain && e.split("@")[1] !== o.domain) throw new HttpError(403, `Use your work email at @${o.domain}.`, "wrong_domain");
  const n = clip(name, 80);
  if (n.length < 2) throw new HttpError(400, "Enter your name.", "bad_name");
  const passHash = hashPassword(checkNewPassword(password));
  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(e) || elsewhere(e)) throw new HttpError(409, "There is already an account with that email. Sign in instead.", "exists");
  if (requests().some((r) => r.email === e && r.status === "pending")) throw new HttpError(409, "A request to join with that email is already waiting for approval.", "already_waiting");
  const keys = storedKeys();
  const k = keys.find((x) => !x.revoked && !x.usedAt && x.hash === sha256(normCode(key)));
  if (!k) throw new HttpError(403, "That company key is not right, or it was already used. Ask your company for an invitation instead.", "bad_key");
  k.usedAt = now(); k.usedBy = e;
  setSetting("company_keys", keys);
  const t = token("omj_", 24);
  const r: JoinRequest = { id: newId("req"), email: e, name: n, passHash, keyEnds: k.ends, at: now(), status: "pending", tokenHash: sha256(t), decidedBy: null, decidedAt: null, claimed: false, userId: null };
  saveRequests([r, ...requests()]);
  return { token: t, request: { id: r.id, email: e } };
}
/** An owner or admin accepts or declines a request. Accepted people become viewers. */
export function decideJoin(reqId: string, accept: boolean, by: User): { request: { email: string; name: string }; user: User | null } {
  const list = requests();
  const r = list.find((x) => x.id === reqId && x.status === "pending");
  if (!r) throw new HttpError(404, "No such request waiting.", "not_found");
  let u: User | null = null;
  if (accept) {
    if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(r.email)) throw new HttpError(409, "There is already an account with that email.", "exists");
    const uid = newId("usr");
    db.prepare("INSERT INTO users (id, email, name, role, pass_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(uid, r.email, r.name, "viewer", r.passHash, now());
    u = userById(uid);
    r.userId = uid;
  }
  r.status = accept ? "accepted" : "declined"; r.decidedBy = by.name; r.decidedAt = now(); r.passHash = "";
  saveRequests(list);
  return { request: { email: r.email, name: r.name }, user: u };
}
/** The person who asked checks their request; once accepted, they are signed in (once). */
export function joinStatus(t: string, ip: string): { status: string; token?: string; user?: User } {
  const h = sha256(String(t ?? ""));
  const list = requests();
  const r = list.find((x) => x.tokenHash === h);
  if (!r || Date.now() - Date.parse(r.at) > 7 * 86400_000) return { status: "unknown" };
  if (r.status !== "accepted" || !r.userId) return { status: r.status };
  if (r.claimed) return { status: "accepted" };
  r.claimed = true;
  saveRequests(list);
  const u = userById(r.userId);
  if (!u || u.disabled) return { status: "declined" };
  return { status: "accepted", token: startSession(u.id, ip, false), user: u };
}

// ---- forgotten passwords ----
const RESET_FAIL = "Those details do not match. Check them, or ask your ObeyMe owner or admin for a reset link.";
/** Self-service: the authenticator code and one recovery code together prove it is the person.
 *  Both are checked before either is used up. */
export function resetWithCodes(email: string, authCode: string, recovery: string, password: string): User {
  const r = db.prepare("SELECT * FROM users WHERE email = ?").get(String(email ?? "").trim().toLowerCase()) as any;
  const a = String(authCode ?? "").trim(), rc = String(recovery ?? "").trim();
  if (!r || r.disabled || !r.totp_secret || !r.pass_hash || !/^\d{6}$/.test(a) || !rc || /^\d{6}$/.test(rc)) throw new HttpError(400, RESET_FAIL, "reset_failed");
  const next = checkNewPassword(password);
  const step = verifyCode(open(r.totp_secret, `totp:${r.id}`), a, r.totp_last_step);
  const list: string[] = JSON.parse(r.recovery);
  const h = hashRecovery(rc);
  if (step === null || !list.includes(h)) throw new HttpError(400, RESET_FAIL, "reset_failed");
  db.prepare("UPDATE users SET pass_hash = ?, totp_last_step = ?, recovery = ? WHERE id = ?").run(hashPassword(next), step, JSON.stringify(list.filter((x) => x !== h)), r.id);
  endAllSessions(r.id);
  return toUser(r);
}
/** An owner or admin makes a one-time reset link (24 hours) for a member of staff. */
export function resetLink(target: User, by: User): string {
  if (target.role === "owner" && by.role !== "owner") throw new HttpError(403, "Only an owner can reset an owner's password.", "forbidden");
  if (target.company && !target.password) throw new HttpError(400, "This person signs in with the company login, so they have no ObeyMe password.", "no_password");
  const t = token("omr_", 24);
  for (const k of (db.prepare("SELECT key FROM settings WHERE key LIKE 'reset:%'").all() as { key: string }[])) {
    const v = setting<any>(k.key, null);
    if (!v || v.uid === target.id || Date.parse(v.expires) < Date.now()) db.prepare("DELETE FROM settings WHERE key = ?").run(k.key);
  }
  setSetting(`reset:${sha256(t)}`, { uid: target.id, by: by.id, expires: new Date(Date.now() + 24 * 3600_000).toISOString() });
  return t;
}
/** Using a reset link. If the person has two-step login, their authenticator code is needed too,
 *  so whoever made the link cannot take over the account. */
export function useResetLink(t: string, password: string, code: string): User {
  const key = `reset:${sha256(String(t ?? ""))}`;
  const v = setting<any>(key, null);
  if (!v || Date.parse(v.expires) < Date.now()) throw new HttpError(404, "This reset link is not valid any more. Ask for a new one.", "bad_reset");
  const r = db.prepare("SELECT * FROM users WHERE id = ?").get(v.uid) as any;
  if (!r || r.disabled) throw new HttpError(404, "This reset link is not valid any more. Ask for a new one.", "bad_reset");
  const next = checkNewPassword(password);
  if (r.totp_secret) checkSecondFactor(r, String(code ?? ""));
  db.prepare("UPDATE users SET pass_hash = ? WHERE id = ?").run(hashPassword(next), r.id);
  db.prepare("DELETE FROM settings WHERE key = ?").run(key);
  endAllSessions(r.id);
  return toUser(r);
}

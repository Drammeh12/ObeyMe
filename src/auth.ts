/**
 * People and sign-in.
 *
 * - The first account (the owner) can only be created with the one-time setup
 *   code printed when the server starts with no accounts, or set in
 *   OBEYME_SETUP_CODE. Nobody who merely reaches the page can claim it.
 * - Everyone else joins by an invitation link from an owner or admin.
 * - Two-step login (an authenticator app) is required for everyone. Until it is
 *   set up, a session can do nothing except set it up.
 * - Sessions last 12 hours, are stored as hashes, and use a SameSite=Strict,
 *   HttpOnly cookie.
 */
import { randomBytes } from "node:crypto";
import { db, now, setting, setSetting } from "./db.ts";
import { hashPassword, checkPassword, sha256, token, id as newId, seal, open, sameText } from "./crypto.ts";
import { newTotpSecret, verifyCode, otpauthUri, newRecoveryCodes, hashRecovery } from "./totp.ts";
import { HttpError } from "./http.ts";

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

export const validEmail = (e: string) => /^[^\s@<>()"']{1,64}@[^\s@<>()"']{1,190}\.[a-z]{2,}$/i.test(e);
function checkNewPassword(p: unknown): string {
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
  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(e)) throw new HttpError(409, "There is already an account with that email.", "exists");
  const uid = newId("usr");
  db.prepare("INSERT INTO users (id, email, name, role, pass_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(uid, e, n, role, hashPassword(checkNewPassword(password)), now());
  return userById(uid)!;
}

// ---- sessions ----
const SESSION_MS = 12 * 3600_000;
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
  if (Date.parse(r.expires_at) < Date.now()) { db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(h); return null; }
  const u = userById(r.user_id);
  if (!u || u.disabled) return null;
  return { user: u, twoStep: !!r.two_step, tokenHash: h };
}
export const endSession = (tokenHash: string) => db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
export const endAllSessions = (uid: string) => db.prepare("DELETE FROM sessions WHERE user_id = ?").run(uid);

/** Password, then the authenticator code (or a recovery code). */
export function login(email: string, password: string, code: string, ip: string): { token: string; user: User; twoStep: boolean } {
  const r = db.prepare("SELECT * FROM users WHERE email = ?").get(String(email).trim().toLowerCase()) as any;
  const ok = checkPassword(String(password), r?.pass_hash ?? null);
  if (!r || !ok || r.disabled) throw new HttpError(401, "Email or password is not right.", "bad_login");
  // With company sign-in required, only owners keep a password, as the way in if the company login fails.
  if (setting<any>("sso", null)?.ssoOnly && r.role !== "owner") throw new HttpError(403, "Your organisation signs in with its company login. Use the company sign-in button.", "sso_only");
  if (!r.totp_secret) return { token: startSession(r.id, ip, false), user: toUser(r), twoStep: false };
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
export function invite(email: string, name: string, role: Role, by: User): string {
  const e = email.trim().toLowerCase();
  if (!validEmail(e)) throw new HttpError(400, "Enter a valid email address.", "bad_email");
  if (!ROLES.includes(role)) throw new HttpError(400, "Choose a role.", "bad_role");
  if (role === "owner" && by.role !== "owner") throw new HttpError(403, "Only an owner can invite another owner.", "forbidden");
  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(e)) throw new HttpError(409, "That person already has an account.", "exists");
  const t = token("omi_", 24);
  db.prepare("DELETE FROM invites WHERE email = ?").run(e);
  db.prepare("INSERT INTO invites (token_hash, email, name, role, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)").run(sha256(t), e, clip(name, 80), role, by.id, new Date(Date.now() + 72 * 3600_000).toISOString());
  return t;
}
const clip = (s: string, n: number) => String(s ?? "").trim().slice(0, n);
export function acceptInvite(t: string, password: string, ip: string): { token: string; user: User } {
  const r = db.prepare("SELECT * FROM invites WHERE token_hash = ?").get(sha256(String(t))) as any;
  if (!r || Date.parse(r.expires_at) < Date.now()) throw new HttpError(404, "This invitation is not valid any more. Ask for a new one.", "bad_invite");
  if (setting<any>("sso", null)?.ssoOnly && r.role !== "owner") throw new HttpError(403, "Your organisation signs in with its company login. Use the company sign-in button to join.", "sso_only");
  const u = insertUser(r.email, r.name || r.email.split("@")[0], r.role, password);
  db.prepare("DELETE FROM invites WHERE token_hash = ?").run(r.token_hash);
  return { token: startSession(u.id, ip, false), user: u };
}
export const invites = () => db.prepare("SELECT email, name, role, expires_at FROM invites WHERE expires_at > ? ORDER BY expires_at DESC").all(now()) as any[];

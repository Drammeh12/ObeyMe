/**
 * Bash Lucent Console: where Bash Lucent manages ObeyMe licences.
 *
 * - One administrator only. The email comes from CONSOLE_ADMIN_EMAIL, and the
 *   account also needs the one-time code printed in this server's log. Once the
 *   administrator exists, registration is closed for good.
 * - Two-step login (an authenticator app) is required.
 * - Each organisation gets a licence key for its own ObeyMe. ObeyMe checks in
 *   hourly with basic facts only (company name, version, where it runs, and
 *   counts of people, agents and today's requests). The console never receives
 *   prompts, answers, receipts or customer data, and cannot use anyone's ObeyMe.
 * - Suspend sets a time after a warning period; from then the organisation's
 *   ObeyMe refuses AI requests, while its people can still sign in and read
 *   everything. Reinstate lifts it at the next check-in.
 *
 *   CONSOLE_ADMIN_EMAIL=you@bashlucent.com npm run console
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, createHash, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { join, extname, resolve, sep } from "node:path";
import { newTotpSecret, verifyCode, otpauthUri, newRecoveryCodes, hashRecovery } from "../src/totp.ts";

const ADMIN_EMAIL = (process.env.CONSOLE_ADMIN_EMAIL ?? "").trim().toLowerCase();
const DATA_DIR = resolve(process.env.CONSOLE_DATA_DIR || process.env.BASHCLOUD_DISK_PATH || "console-data");
const TRUST_PROXY = process.env.TRUST_PROXY === "1";
const UI = resolve(import.meta.dirname, "ui");
const SHARED = resolve(import.meta.dirname, "..", "ui");

mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(join(DATA_DIR, "console.db"));
db.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS admin (id INTEGER PRIMARY KEY CHECK (id = 1), email TEXT NOT NULL, pass_hash TEXT NOT NULL, totp_secret TEXT, totp_last_step INTEGER NOT NULL DEFAULT 0, recovery TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, two_step INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL, contact TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, key_ends TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active', reason TEXT, effective_at TEXT, created_at TEXT NOT NULL, last_checkin_at TEXT, facts TEXT);
  CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, text TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);

const now = () => new Date().toISOString();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const token = (p: string, n = 32) => `${p}${randomBytes(n).toString("base64url")}`;
const log = (text: string) => db.prepare("INSERT INTO events (at, text) VALUES (?, ?)").run(now(), text);
function hashPassword(p: string): string { const salt = randomBytes(16); return `scrypt$${salt.toString("hex")}$${scryptSync(p, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex")}`; }
function checkPassword(p: string, stored: string | null): boolean {
  if (!stored) { scryptSync(p, "x", 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }); return false; }
  const [, salt, hash] = stored.split("$");
  const got = scryptSync(p, Buffer.from(salt, "hex"), 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(got, Buffer.from(hash, "hex"));
}
const same = (a: string, b: string) => { const x = Buffer.from(sha256(a)), y = Buffer.from(sha256(b)); return timingSafeEqual(x, y); };
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const code = (n: number) => { const b = randomBytes(n); let s = ""; for (let i = 0; i < n; i++) s += ALPHABET[b[i] % 32]; return s; };

class HttpError extends Error { status: number; code: string; constructor(status: number, message: string, code: string) { super(message); this.status = status; this.code = code; } }
const admin = () => db.prepare("SELECT * FROM admin WHERE id = 1").get() as any;
function setupCode(): string | null {
  if (admin()) return null;
  const r = db.prepare("SELECT value FROM settings WHERE key = 'setup_code'").get() as any;
  if (r) return r.value;
  const c = code(12);
  db.prepare("INSERT INTO settings (key, value) VALUES ('setup_code', ?)").run(c);
  return c;
}

// ---- sessions ----
const SESSION_MS = 8 * 3600_000;
function startSession(twoStep: boolean): string {
  const t = token("bls_");
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now());
  db.prepare("INSERT INTO sessions (token_hash, created_at, expires_at, two_step) VALUES (?, ?, ?, ?)").run(sha256(t), now(), new Date(Date.now() + SESSION_MS).toISOString(), twoStep ? 1 : 0);
  return t;
}
function session(req: IncomingMessage): { tokenHash: string; twoStep: boolean } | null {
  const t = (req.headers.cookie ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith("bl_session="))?.slice(11);
  if (!t || !/^bls_[A-Za-z0-9_-]{43}$/.test(t)) return null;
  const r = db.prepare("SELECT * FROM sessions WHERE token_hash = ?").get(sha256(t)) as any;
  if (!r || Date.parse(r.expires_at) < Date.now()) return null;
  return { tokenHash: r.token_hash, twoStep: !!r.two_step };
}
const HTTPS = TRUST_PROXY || (process.env.CONSOLE_PUBLIC_URL ?? "").startsWith("https://");
const cookie = (v: string, age: number) => `bl_session=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${HTTPS ? "; Secure" : ""}`;

// ---- requests ----
async function body(req: IncomingMessage): Promise<any> {
  let n = 0; const parts: Buffer[] = [];
  for await (const c of req) { n += (c as Buffer).length; if (n > 64 * 1024) throw new HttpError(413, "Too large.", "too_large"); parts.push(c as Buffer); }
  try { return parts.length ? JSON.parse(Buffer.concat(parts).toString("utf8")) : {}; } catch { throw new HttpError(400, "Send JSON.", "bad_json"); }
}
function send(res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(data));
}
const ip = (req: IncomingMessage) => (TRUST_PROXY ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() : "") || req.socket.remoteAddress || "?";
const hits = new Map<string, number[]>();
function limited(k: string, max: number, ms: number): boolean { const t = Date.now(); const l = (hits.get(k) ?? []).filter((x) => t - x < ms); l.push(t); hits.set(k, l); return l.length > max; }
const sameSite = (req: IncomingMessage) => { const s = req.headers["sec-fetch-site"]; if (s) return s === "same-origin" || s === "none"; const o = req.headers.origin; return !o || o === `${HTTPS ? "https" : "http"}://${req.headers.host}`; };

function checkSecond(r: any, c: string) {
  const v = String(c ?? "").trim();
  if (!v) throw new HttpError(401, "Enter the 6-digit code from your authenticator app.", "code_needed");
  if (/^\d{6}$/.test(v)) {
    const step = verifyCode(r.totp_secret, v, r.totp_last_step);
    if (step === null) throw new HttpError(401, "That code is not right, or was already used.", "bad_code");
    db.prepare("UPDATE admin SET totp_last_step = ? WHERE id = 1").run(step);
  } else {
    const list: string[] = JSON.parse(r.recovery); const h = hashRecovery(v);
    if (!list.includes(h)) throw new HttpError(401, "That code is not right, or was already used.", "bad_code");
    db.prepare("UPDATE admin SET recovery = ? WHERE id = 1").run(JSON.stringify(list.filter((x) => x !== h)));
  }
}

const publicOrg = (o: any) => ({ id: o.id, name: o.name, contact: o.contact, keyEnds: o.key_ends, status: o.status, reason: o.reason, effectiveAt: o.effective_at, createdAt: o.created_at, lastCheckinAt: o.last_checkin_at, facts: o.facts ? JSON.parse(o.facts) : null });
const licenceKey = () => { const s = code(30); return `BLC-${s.match(/.{5}/g)!.join("-")}`; };

async function api(req: IncomingMessage, res: ServerResponse, path: string, method: string): Promise<void> {
  const addr = ip(req);
  // ---- ObeyMe installations check in with their licence key ----
  if (path === "/api/v1/checkin" && method === "POST") {
    if (limited(`ci:${addr}`, 120, 60_000)) throw new HttpError(429, "Too many requests.", "rate_limited");
    const k = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "").trim();
    const o = k ? db.prepare("SELECT * FROM orgs WHERE key_hash = ?").get(sha256(k)) as any : null;
    if (!o) throw new HttpError(401, "Unknown licence key.", "bad_licence");
    const b = await body(req);
    const n = (v: unknown) => Math.max(0, Math.min(1e9, Math.floor(Number(v) || 0)));
    const facts = { company: String(b.company ?? "").slice(0, 120) || null, version: String(b.version ?? "").slice(0, 20), location: ["on_premises", "nigeria", "outside", "unknown"].includes(b.location) ? b.location : "unknown", demo: !!b.demo, people: n(b.people), activeAgents: n(b.activeAgents), requestsToday: n(b.requestsToday) };
    db.prepare("UPDATE orgs SET last_checkin_at = ?, facts = ? WHERE id = ?").run(now(), JSON.stringify(facts), o.id);
    return send(res, 200, { status: o.status, reason: o.reason, effectiveAt: o.effective_at, message: o.status === "suspended" ? "Contact Bash Lucent about this licence." : null });
  }
  if (method !== "GET" && !sameSite(req)) throw new HttpError(403, "Blocked: this request did not come from this site.", "cross_site");
  if (method === "GET" && path === "/api/state") { const s = session(req); return send(res, 200, { registered: !!admin(), signedIn: !!s, twoStepNeeded: s ? !s.twoStep : false, hasTwoStep: !!admin()?.totp_secret }); }
  if (method === "POST" && path === "/api/register") {
    if (limited(`reg:${addr}`, 10, 15 * 60_000)) throw new HttpError(429, "Too many attempts. Wait 15 minutes.", "rate_limited");
    if (admin()) throw new HttpError(409, "Registration is closed: the console already has its administrator.", "closed");
    if (!ADMIN_EMAIL) throw new HttpError(503, "CONSOLE_ADMIN_EMAIL is not set on this server.", "no_admin_email");
    const b = await body(req);
    const email = String(b.email ?? "").trim().toLowerCase(), pw = String(b.password ?? "");
    const want = setupCode()!;
    if (!same(email, ADMIN_EMAIL) || !same(String(b.code ?? "").trim().toUpperCase(), want)) throw new HttpError(403, "Only the Bash Lucent administrator can register here, with the setup code from the server's log.", "not_allowed");
    if (pw.length < 12 || pw.length > 200) throw new HttpError(400, "Use a password of at least 12 characters.", "weak_password");
    db.prepare("INSERT INTO admin (id, email, pass_hash, created_at) VALUES (1, ?, ?, ?)").run(email, hashPassword(pw), now());
    db.prepare("DELETE FROM settings WHERE key = 'setup_code'").run();
    log(`The administrator registered (${email}). Registration is now closed.`);
    return send(res, 200, { ok: true, twoStepNeeded: true }, { "set-cookie": cookie(startSession(false), SESSION_MS / 1000) });
  }
  if (method === "POST" && path === "/api/login") {
    const b = await body(req);
    const email = String(b.email ?? "").trim().toLowerCase();
    if (limited(`login:${addr}`, 10, 15 * 60_000)) throw new HttpError(429, "Too many sign-in attempts. Wait 15 minutes.", "rate_limited");
    const a = admin();
    const ok = checkPassword(String(b.password ?? ""), a && same(email, a.email) ? a.pass_hash : null);
    if (!a || !ok) { log(`A failed sign-in from ${addr}.`); throw new HttpError(401, "Email or password is not right.", "bad_login"); }
    if (!a.totp_secret) return send(res, 200, { ok: true, twoStepNeeded: true }, { "set-cookie": cookie(startSession(false), SESSION_MS / 1000) });
    checkSecond(a, b.code);
    log(`The administrator signed in from ${addr}.`);
    return send(res, 200, { ok: true }, { "set-cookie": cookie(startSession(true), SESSION_MS / 1000) });
  }
  const s = session(req);
  if (!s) throw new HttpError(401, "Please sign in.", "signed_out");
  if (method === "POST" && path === "/api/logout") { db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(s.tokenHash); return send(res, 200, { ok: true }, { "set-cookie": cookie("", 0) }); }
  if (method === "POST" && path === "/api/2fa/start") {
    if (admin().totp_secret) throw new HttpError(400, "Two-step login is already on.", "already_on");
    const secret = newTotpSecret();
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('pending_totp', ?)").run(secret);
    return send(res, 200, { secret, uri: otpauthUri(secret, admin().email, "Bash Lucent Console") });
  }
  if (method === "POST" && path === "/api/2fa/confirm") {
    const secret = (db.prepare("SELECT value FROM settings WHERE key = 'pending_totp'").get() as any)?.value;
    if (!secret) throw new HttpError(400, "Start the setup again.", "no_setup");
    const step = verifyCode(secret, String((await body(req)).code ?? ""), 0);
    if (step === null) throw new HttpError(400, "That code is not right. Check the time on your phone and try the newest code.", "bad_code");
    const { codes, hashes } = newRecoveryCodes();
    db.prepare("UPDATE admin SET totp_secret = ?, totp_last_step = ?, recovery = ? WHERE id = 1").run(secret, step, JSON.stringify(hashes));
    db.prepare("DELETE FROM settings WHERE key = 'pending_totp'").run();
    db.prepare("UPDATE sessions SET two_step = 1 WHERE token_hash = ?").run(s.tokenHash);
    log("The administrator turned on two-step login.");
    return send(res, 200, { recoveryCodes: codes });
  }
  if (!s.twoStep) throw new HttpError(403, "Set up two-step login first.", "two_step_required");

  if (method === "GET" && path === "/api/orgs") return send(res, 200, { orgs: (db.prepare("SELECT * FROM orgs ORDER BY name").all() as any[]).map(publicOrg), events: db.prepare("SELECT at, text FROM events ORDER BY id DESC LIMIT 30").all() });
  if (method === "POST" && path === "/api/orgs") {
    const b = await body(req);
    const name = String(b.name ?? "").trim().slice(0, 120), contact = String(b.contact ?? "").trim().toLowerCase().slice(0, 254);
    if (name.length < 2) throw new HttpError(400, "Enter the organisation's name.", "bad_name");
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(contact)) throw new HttpError(400, "Enter a contact email.", "bad_contact");
    const k = licenceKey();
    const id = `org_${randomBytes(8).toString("hex")}`;
    db.prepare("INSERT INTO orgs (id, name, contact, key_hash, key_ends, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, name, contact, sha256(k), k.slice(-5), now());
    log(`Added ${name} and made its licence key.`);
    return send(res, 201, { org: publicOrg(db.prepare("SELECT * FROM orgs WHERE id = ?").get(id)), licenceKey: k });
  }
  const m = path.match(/^\/api\/orgs\/(org_[0-9a-f]{16})\/(suspend|reinstate|key)$/);
  if (m && method === "POST") {
    const o = db.prepare("SELECT * FROM orgs WHERE id = ?").get(m[1]) as any;
    if (!o) throw new HttpError(404, "No such organisation.", "not_found");
    const b = await body(req);
    if (m[2] === "suspend") {
      const reason = String(b.reason ?? "").trim().slice(0, 300);
      if (reason.length < 3) throw new HttpError(400, "Give a reason. The organisation will see it.", "no_reason");
      const hours = Math.max(0, Math.min(720, Math.floor(Number(b.graceHours ?? 72))));
      const at = new Date(Date.now() + hours * 3600_000).toISOString();
      db.prepare("UPDATE orgs SET status = 'suspended', reason = ?, effective_at = ? WHERE id = ?").run(reason, at, o.id);
      log(`Suspended ${o.name} from ${new Date(at).toUTCString().replace(/:\d\d GMT$/, " UTC")} (${hours} hours' notice): ${reason}`);
    } else if (m[2] === "reinstate") {
      db.prepare("UPDATE orgs SET status = 'active', reason = NULL, effective_at = NULL WHERE id = ?").run(o.id);
      log(`Reinstated ${o.name}.`);
    } else {
      const k = licenceKey();
      db.prepare("UPDATE orgs SET key_hash = ?, key_ends = ? WHERE id = ?").run(sha256(k), k.slice(-5), o.id);
      log(`Made a new licence key for ${o.name}; the old key stopped working.`);
      return send(res, 200, { org: publicOrg(db.prepare("SELECT * FROM orgs WHERE id = ?").get(o.id)), licenceKey: k });
    }
    return send(res, 200, { org: publicOrg(db.prepare("SELECT * FROM orgs WHERE id = ?").get(o.id)) });
  }
  throw new HttpError(404, "Not found.", "not_found");
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml" };
const SECURITY = { "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY", ...(HTTPS ? { "strict-transport-security": "max-age=31536000" } : {}) };
function file(res: ServerResponse, path: string) {
  const shared: Record<string, string> = { "/logo.png": join(SHARED, "logo.png"), "/qr.js": join(SHARED, "qr.js"), "/icon.svg": join(SHARED, "icon.svg") };
  const p = shared[path] ?? resolve(UI, "." + (path === "/" ? "/index.html" : path));
  if (!shared[path] && !p.startsWith(UI + sep)) { res.writeHead(404); return res.end(); }
  if (!existsSync(p)) { res.writeHead(404, SECURITY); return res.end("Not found"); }
  res.writeHead(200, { "content-type": TYPES[extname(p)] ?? "application/octet-stream", "cache-control": "no-cache", ...SECURITY });
  res.end(readFileSync(p));
}

const port = Number(process.env.PORT) || 4710;
createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  try {
    if (url.pathname === "/health") return send(res, 200, { ok: true });
    if (url.pathname.startsWith("/api/")) return await api(req, res, url.pathname, req.method ?? "GET");
    if (req.method !== "GET") { res.writeHead(405); return res.end(); }
    return file(res, url.pathname);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message, code: e.code });
    console.error(e);
    return send(res, 500, { error: "Something went wrong.", code: "internal" });
  }
}).listen(port, () => {
  console.log(`Bash Lucent Console on http://localhost:${port}`);
  if (!ADMIN_EMAIL) console.log("  Set CONSOLE_ADMIN_EMAIL to the one email allowed to register as administrator.");
  const c = setupCode();
  if (c) console.log(`  No administrator yet. Register with ${ADMIN_EMAIL || "CONSOLE_ADMIN_EMAIL"} and this one-time setup code: ${c}`);
});

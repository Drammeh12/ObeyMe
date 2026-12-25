/**
 * The database: SQLite files, using Node's own driver. Numbered migrations run
 * once, in order, each in a transaction.
 *
 * The data directory is OBEYME_DATA_DIR, else Bash Cloud's persistent disk
 * (BASHCLOUD_DISK_PATH) when running there, else ./data.
 *
 * One company per installation is the normal case: one database in the data
 * directory. With OBEYME_HOSTED=1 (a hosted ObeyMe where anyone can create a
 * company account), every company gets its own folder under spaces/, with its
 * own database, keys and backups, so one company's data never sits in another's
 * file. A small directory database finds the right company from an email, a
 * key or a link. The data that was in the data directory before stays as the
 * company "main".
 */
import { DatabaseSync } from "node:sqlite";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, chmodSync, existsSync, renameSync, readdirSync, copyFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";

// Everything this server writes (database, keys) is readable by its own user only.
process.umask(0o077);

export const ROOT_DIR = resolve(process.env.OBEYME_DATA_DIR || process.env.BASHCLOUD_DISK_PATH || "data");
mkdirSync(ROOT_DIR, { recursive: true, mode: 0o700 });
try { chmodSync(ROOT_DIR, 0o700); } catch { /* best effort */ }

/** Hosted: many companies, each in its own space, with open sign-up. On by
 *  itself on Bash Cloud (where ObeyMe runs as a public demo); OBEYME_HOSTED=0
 *  turns it off, OBEYME_HOSTED=1 turns it on anywhere. */
export const HOSTED = process.env.OBEYME_HOSTED === "1" || (process.env.OBEYME_HOSTED !== "0" && !!process.env.BASHCLOUD_DISK_PATH);

interface Space { id: string; dir: string; db: DatabaseSync; cache: Map<string, unknown> }
const spaces = new Map<string, Space>();
const als = new AsyncLocalStorage<Space>();

function openDb(file: string): DatabaseSync {
  const d = new DatabaseSync(file);
  d.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  return d;
}
function openSpace(id: string): Space {
  const have = spaces.get(id);
  if (have) return have;
  const dir = id === "main" ? ROOT_DIR : join(ROOT_DIR, "spaces", id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sp: Space = { id, dir, db: openDb(join(dir, "obeyme.db")), cache: new Map() };
  migrate(sp.db);
  spaces.set(id, sp);
  return sp;
}

/** The company space this request or job runs in ("main" unless hosted). */
export const space = (): Space => als.getStore() ?? openSpace("main");
export const spaceId = () => space().id;
/** The current space's folder: its database, key files and backups. */
export const dataDir = () => space().dir;
/** Per-space memory for values worth keeping, such as loaded keys. */
export const spaceCache = () => space().cache;
/** The current space's database. */
export const db: DatabaseSync = new Proxy({} as DatabaseSync, {
  get(_t, k) { const d = space().db as any; const v = d[k]; return typeof v === "function" ? v.bind(d) : v; },
});
export const validSpaceId = (id: unknown): id is string => typeof id === "string" && (id === "main" || /^sp_[0-9a-f]{16}$/.test(id));
export const spaceExists = (id: string) => validSpaceId(id) && (id === "main" || existsSync(join(ROOT_DIR, "spaces", id, "obeyme.db")));
/** Runs fn inside a company's space; everything it awaits stays there. */
export function inSpace<T>(id: string, fn: () => T): T {
  if (!validSpaceId(id)) throw new Error("bad space");
  return als.run(openSpace(id), fn);
}

/** Runs fn in one transaction: all of it happens, or none of it. */
export function tx<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

const ROLES = "'owner','admin','approver','auditor','viewer'";

const MIGRATIONS: string[] = [
  // 1: people, sessions, invitations and settings.
  `CREATE TABLE users (
     id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
     role TEXT NOT NULL CHECK (role IN (${ROLES})),
     pass_hash TEXT, totp_secret TEXT, totp_last_step INTEGER NOT NULL DEFAULT 0, recovery TEXT NOT NULL DEFAULT '[]',
     disabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_login_at TEXT
   );
   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at TEXT NOT NULL, expires_at TEXT NOT NULL, ip TEXT, two_step INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE invites (
     token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL,
     role TEXT NOT NULL CHECK (role IN (${ROLES})), created_by TEXT NOT NULL, expires_at TEXT NOT NULL
   );
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,

  // 2: AI providers and the models they serve.
  `CREATE TABLE providers (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL, api_key TEXT,
     location TEXT NOT NULL CHECK (location IN ('on_premises','nigeria','outside')),
     max_level INTEGER NOT NULL CHECK (max_level BETWEEN 1 AND 4),
     authorisation_ref TEXT, enabled INTEGER NOT NULL DEFAULT 1,
     last_ok_at TEXT, last_error TEXT, created_at TEXT NOT NULL
   );
   CREATE TABLE models (
     id TEXT PRIMARY KEY, alias TEXT NOT NULL, provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
     upstream TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
     UNIQUE (alias, provider_id)
   );`,

  // 3: agents, tools, what each agent may do with each tool, delegations and actions.
  `CREATE TABLE agents (
     id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, owner_id TEXT NOT NULL REFERENCES users(id),
     department TEXT NOT NULL DEFAULT '', purpose TEXT NOT NULL DEFAULT '',
     level INTEGER NOT NULL CHECK (level BETWEEN 1 AND 4),
     status TEXT NOT NULL CHECK (status IN ('active','paused','revoked')),
     key_hash TEXT UNIQUE, key_hint TEXT, sensitive TEXT NOT NULL DEFAULT 'block' CHECK (sensitive IN ('block','redact')),
     models TEXT NOT NULL DEFAULT '[]', daily_limit INTEGER NOT NULL DEFAULT 1000,
     created_at TEXT NOT NULL, revoked_at TEXT, last_used_at TEXT
   );
   CREATE TABLE tools (
     id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '',
     url TEXT NOT NULL, secret TEXT NOT NULL, money INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
   );
   CREATE TABLE grants (
     agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
     tool_id TEXT NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
     mode TEXT NOT NULL CHECK (mode IN ('allow','approve','approve2','deny')),
     auto_limit INTEGER, one_limit INTEGER,
     PRIMARY KEY (agent_id, tool_id)
   );
   CREATE TABLE delegations (
     id TEXT PRIMARY KEY, from_agent TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
     to_agent TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, parent_id TEXT REFERENCES delegations(id) ON DELETE CASCADE,
     depth INTEGER NOT NULL, purpose TEXT NOT NULL, grants TEXT NOT NULL,
     created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
   );
   CREATE TABLE actions (
     id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, tool_id TEXT NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
     delegation_id TEXT, input TEXT NOT NULL, amount INTEGER,
     status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','executed','failed','expired','denied')),
     needed INTEGER NOT NULL DEFAULT 0, approvals TEXT NOT NULL DEFAULT '[]', decided_by TEXT, reason TEXT,
     result TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, done_at TEXT
   );
   CREATE INDEX actions_status ON actions(status, created_at);
   CREATE TABLE usage (agent_id TEXT NOT NULL, day TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (agent_id, day));`,

  // 4: the Sovereignty Receipts: append-only, each linked to the one before and signed.
  `CREATE TABLE receipts (
     seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, kind TEXT NOT NULL,
     agent_id TEXT, decision TEXT, body TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, signature TEXT NOT NULL
   );
   CREATE INDEX receipts_agent ON receipts(agent_id, seq);
   CREATE INDEX receipts_kind ON receipts(kind, seq);
   CREATE TRIGGER receipts_no_update BEFORE UPDATE ON receipts BEGIN SELECT RAISE(ABORT, 'receipts are append-only'); END;
   CREATE TRIGGER receipts_no_delete BEFORE DELETE ON receipts BEGIN SELECT RAISE(ABORT, 'receipts are append-only'); END;
   CREATE TABLE prompts (receipt_id TEXT PRIMARY KEY, sealed TEXT NOT NULL);`,

  // 5: people who sign in with their company's login (OpenID Connect).
  `ALTER TABLE users ADD COLUMN sso_iss TEXT;
   ALTER TABLE users ADD COLUMN sso_sub TEXT;
   CREATE UNIQUE INDEX users_sso ON users(sso_iss, sso_sub) WHERE sso_iss IS NOT NULL;`,

  // 6: invitations carry a short code as well as the link.
  `ALTER TABLE invites ADD COLUMN code_hash TEXT;`,

  // 7: wrong invitation codes are counted; five end the invitation.
  `ALTER TABLE invites ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;`,

  // 8: sessions end after a while without activity.
  `ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;`,

  // 9: agents that mask details with placeholders and put them back in the answer (sensitive = 'redact' with restore = 1).
  `ALTER TABLE agents ADD COLUMN restore INTEGER NOT NULL DEFAULT 0;`,

  // 10: the Vault. Real identifiers sealed here; other systems get tokens. Destinations are outside services
  // that receive tokenized data through ObeyMe. Each agent's Vault access: none, tokenize, or tokenize and detokenize.
  `CREATE TABLE vault_tokens (
     token TEXT PRIMARY KEY, kind TEXT NOT NULL, finger TEXT NOT NULL UNIQUE, sealed TEXT NOT NULL,
     created_at TEXT NOT NULL, last_used_at TEXT
   );
   CREATE TABLE vault_destinations (
     id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, url TEXT NOT NULL, location TEXT NOT NULL,
     headers TEXT NOT NULL DEFAULT '', restore INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
   );
   ALTER TABLE agents ADD COLUMN vault TEXT NOT NULL DEFAULT 'none';`,

  // 11: receipts also carry a post-quantum signature (ML-DSA-65, FIPS 204) next to the Ed25519 one.
  `ALTER TABLE receipts ADD COLUMN pq_signature TEXT;`,

  // 12: passkeys (fingerprint, face or device PIN). Only public keys.
  `CREATE TABLE passkey_handles (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, handle TEXT NOT NULL UNIQUE);
   CREATE TABLE passkeys (
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, public_key TEXT NOT NULL, alg INTEGER NOT NULL,
     sign_count INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL, aaguid TEXT, backed_up INTEGER NOT NULL DEFAULT 0, transports TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL, last_used_at TEXT
   );
   CREATE INDEX passkeys_user ON passkeys(user_id);`,
];

function migrate(d: DatabaseSync): void {
  d.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set((d.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((r) => r.version));
  MIGRATIONS.forEach((sql, i) => {
    if (done.has(i + 1)) return;
    d.exec("BEGIN IMMEDIATE");
    try {
      d.exec(sql);
      d.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(i + 1, new Date().toISOString());
      d.exec("COMMIT");
    } catch (e) { d.exec("ROLLBACK"); throw e; }
  });
}
openSpace("main");

export const now = () => new Date().toISOString();

export function setting<T>(key: string, fallback: T): T {
  const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  if (!r) return fallback;
  try { return JSON.parse(r.value) as T; } catch { return fallback; }
}
export function setSetting(key: string, value: unknown): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
}

// ---------- the directory (hosted only) ----------
// Which space an email, a company key, an agent key or a link belongs to.
// Only fingerprints of keys and links are kept here, never the keys.
const directory = HOSTED ? openDb(join(ROOT_DIR, "directory.db")) : null;
directory?.exec(`CREATE TABLE IF NOT EXISTS companies (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS lookup (kind TEXT NOT NULL, k TEXT NOT NULL, space_id TEXT NOT NULL, PRIMARY KEY (kind, k));
  CREATE INDEX IF NOT EXISTS lookup_space ON lookup(space_id);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);

export type LookupKind = "email" | "ckey" | "join" | "reset" | "agent" | "passkey";
export function lookup(kind: LookupKind, k: string): string | null {
  if (!directory || !k) return null;
  const r = directory.prepare("SELECT space_id FROM lookup WHERE kind = ? AND k = ?").get(kind, k) as { space_id: string } | undefined;
  return r && spaceExists(r.space_id) ? r.space_id : null;
}
/** Every space: "main", then each company created here. */
export function spaceIds(): string[] {
  if (!directory) return ["main"];
  return ["main", ...(directory.prepare("SELECT id FROM companies ORDER BY created_at").all() as { id: string }[]).map((r) => r.id).filter(spaceExists)];
}
export const companyCount = () => (directory ? (directory.prepare("SELECT COUNT(*) AS n FROM companies").get() as { n: number }).n : 0);
export function createSpace(name: string): string {
  if (!directory) throw new Error("not hosted");
  const id = `sp_${randomBytes(8).toString("hex")}`;
  openSpace(id);
  directory.prepare("INSERT INTO companies (id, name, created_at) VALUES (?, ?, ?)").run(id, name, new Date().toISOString());
  return id;
}
/** Runs fn in every space, one after another; a failure in one does not stop the others. */
export function forEachSpace(fn: () => void, label = "job"): void {
  for (const id of spaceIds()) { try { inSpace(id, fn); } catch (e) { console.error(`${label} (${id}):`, e); } }
}
/** Rebuilds the directory entries of the current space from its own database. */
export function syncLookup(): void {
  if (!directory) return;
  const sp = space(), d = sp.db;
  const rows: [LookupKind, string][] = [];
  for (const r of d.prepare("SELECT email FROM users").all() as { email: string }[]) rows.push(["email", r.email]);
  for (const r of d.prepare("SELECT id FROM passkeys").all() as { id: string }[]) rows.push(["passkey", r.id]);
  for (const r of d.prepare("SELECT email FROM invites WHERE expires_at > ?").all(new Date().toISOString()) as { email: string }[]) rows.push(["email", r.email]);
  for (const r of d.prepare("SELECT key_hash FROM agents WHERE key_hash IS NOT NULL").all() as { key_hash: string }[]) rows.push(["agent", r.key_hash]);
  const get = (key: string) => { const r = d.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined; try { return r ? JSON.parse(r.value) : null; } catch { return null; } };
  for (const k of (get("company_keys") ?? []) as any[]) if (!k.revoked && !k.usedAt) rows.push(["ckey", k.hash]);
  for (const r of (get("join_requests") ?? []) as any[]) if (r.status === "pending" || (r.status === "accepted" && !r.claimed)) rows.push(["join", r.tokenHash]);
  for (const r of d.prepare("SELECT key FROM settings WHERE key LIKE 'reset:%'").all() as { key: string }[]) rows.push(["reset", r.key.slice(6)]);
  directory.exec("BEGIN IMMEDIATE");
  try {
    directory.prepare("DELETE FROM lookup WHERE space_id = ?").run(sp.id);
    const add = directory.prepare("INSERT OR IGNORE INTO lookup (kind, k, space_id) VALUES (?, ?, ?)");
    for (const [kind, k] of rows) add.run(kind, k, sp.id);
    directory.exec("COMMIT");
  } catch (e) { directory.exec("ROLLBACK"); throw e; }
}
/** Settings for the whole installation (the licence), shared by every space. */
export function rootSetting<T>(key: string, fallback: T): T {
  if (!directory) return inSpace("main", () => setting(key, fallback));
  const r = directory.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  if (!r) return fallback;
  try { return JSON.parse(r.value) as T; } catch { return fallback; }
}
export function setRootSetting(key: string, value: unknown): void {
  if (!directory) return inSpace("main", () => setSetting(key, value));
  directory.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
}
/**
 * Removing old accounts (hosted only), once, when an operator asks:
 *
 *   OBEYME_RESET_ONCE=<any word>      do it once for this word; a new word does it again
 *   OBEYME_RESET_KEEP=a@x.com,b@y.ng  company accounts with any of these emails stay, whole
 *
 * Every other company account is moved out of use into removed/<date>/ in the data directory,
 * not deleted: its people can no longer sign in and their emails are free to sign up again, but
 * an operator can still put a folder back by hand if one was removed by mistake. The word is
 * remembered, so leaving the setting in place does not remove new accounts at the next restart.
 */
function resetOnce(): void {
  const word = (process.env.OBEYME_RESET_ONCE ?? "").trim();
  if (!directory || !word) return;
  const done = rootSetting<string[]>("reset_done", []);
  if (done.includes(word)) { console.log(`Old accounts: already removed for "${word}". Remove OBEYME_RESET_ONCE, or use a new word to do it again.`); return; }
  const keep = new Set((process.env.OBEYME_RESET_KEEP ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const archive = join(ROOT_DIR, "removed", stamp);
  const kept: string[] = [], removed: string[] = [];
  for (const id of spaceIds()) {
    const sp = openSpace(id);
    const emails = (sp.db.prepare("SELECT email FROM users").all() as { email: string }[]).map((r) => r.email.toLowerCase());
    const name = id === "main" ? "main" : ((directory.prepare("SELECT name FROM companies WHERE id = ?").get(id) as { name: string } | undefined)?.name ?? id);
    if (emails.some((e) => keep.has(e))) { kept.push(`${name} (${emails.length} people)`); continue; }
    if (id === "main" && emails.length === 0) continue;
    mkdirSync(archive, { recursive: true, mode: 0o700 });
    sp.db.close(); spaces.delete(id);
    if (id === "main") {
      // The first company's data sits in the data directory itself: move its database and backups, keep a copy of its keys.
      const to = join(archive, "main"); mkdirSync(to, { recursive: true, mode: 0o700 });
      for (const f of readdirSync(ROOT_DIR)) {
        if (/^obeyme\.db(-wal|-shm)?$/.test(f) || f === "backups") renameSync(join(ROOT_DIR, f), join(to, f));
        else if (/\.(key|pem|json)$/.test(f)) copyFileSync(join(ROOT_DIR, f), join(to, f));
      }
    } else {
      renameSync(join(ROOT_DIR, "spaces", id), join(archive, id));
      directory.prepare("DELETE FROM companies WHERE id = ?").run(id);
    }
    directory.prepare("DELETE FROM lookup WHERE space_id = ?").run(id);
    removed.push(`${name} (${emails.length} ${emails.length === 1 ? "person" : "people"})`);
  }
  if (removed.length) writeFileSync(join(archive, "README.txt"), `Company accounts removed from use on ${new Date().toISOString()} (OBEYME_RESET_ONCE="${word}").\nKept: ${kept.join(", ") || "none"}.\nRemoved: ${removed.join(", ")}.\nTo put one back: stop ObeyMe, move its folder back under spaces/ (or main's files back into the data directory), and ask Bash Lucent to add it to directory.db.\n`, { mode: 0o600 });
  setRootSetting("reset_done", [...done, word]);
  setRootSetting("reset_last", { at: new Date().toISOString(), word, kept, removed, archive: removed.length ? archive : null });
  console.log(`Old accounts: removed ${removed.length} (${removed.join(", ") || "none"}); kept ${kept.length} (${kept.join(", ") || "none"}).${removed.length ? ` Moved to ${archive}.` : ""}`);
}
try { resetOnce(); } catch (e) { console.error("Old accounts: could not remove them:", e); }
if (directory) { for (const id of spaceIds()) inSpace(id, syncLookup); }

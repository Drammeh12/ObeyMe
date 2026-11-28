/**
 * The database: one SQLite file in the data directory, using Node's own driver.
 * Numbered migrations run once, in order, each in a transaction.
 *
 * The data directory is OBEYME_DATA_DIR, else Bash Cloud's persistent disk
 * (BASHCLOUD_DISK_PATH) when running there, else ./data.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import { join, resolve } from "node:path";

// Everything this server writes (database, keys) is readable by its own user only.
process.umask(0o077);

export const DATA_DIR = resolve(process.env.OBEYME_DATA_DIR || process.env.BASHCLOUD_DISK_PATH || "data");
mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
try { chmodSync(DATA_DIR, 0o700); } catch { /* best effort */ }

export const db = new DatabaseSync(join(DATA_DIR, "obeyme.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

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
];

function migrate(): void {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set((db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((r) => r.version));
  MIGRATIONS.forEach((sql, i) => {
    if (done.has(i + 1)) return;
    tx(() => {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(i + 1, new Date().toISOString());
    });
  });
}
migrate();

export const now = () => new Date().toISOString();

export function setting<T>(key: string, fallback: T): T {
  const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  if (!r) return fallback;
  try { return JSON.parse(r.value) as T; } catch { return fallback; }
}
export function setSetting(key: string, value: unknown): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
}

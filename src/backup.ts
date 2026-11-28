/**
 * Backups: a full copy of the database, made with SQLite's VACUUM INTO (a
 * consistent copy while the server runs), compressed and sealed with the
 * master key (AES-256-GCM). The newest 7 are kept in the data directory;
 * owners and admins can download them to keep elsewhere.
 *
 * A backup can only be opened with the master key, so keep a copy of
 * OBEYME_DATA_KEY somewhere safe and apart from the backups. Restore with
 * scripts/restore-backup.mjs.
 *
 *   OBEYME_BACKUP_HOURS   hours between automatic backups (default 24, 0 = off)
 */
import { gzipSync } from "node:zlib";
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { db, dataDir } from "./db.ts";
import { sealBytes } from "./crypto.ts";
import { issue } from "./receipts.ts";

const dirOf = () => join(dataDir(), "backups");
const KEEP = 7;
const NAME = /^obeyme-\d{4}-\d{2}-\d{2}T\d{6}Z\.obk$/;

export interface Backup { name: string; size: number; at: string }

export function list(): Backup[] {
  const DIR = dirOf();
  if (!existsSync(DIR)) return [];
  return readdirSync(DIR).filter((n) => NAME.test(n)).sort().reverse().map((n) => { const st = statSync(join(DIR, n)); return { name: n, size: st.size, at: st.mtime.toISOString() }; });
}

export function make(by = "schedule"): Backup {
  const DIR = dirOf();
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").replace(/^(\d{4})(\d{2})(\d{2})/, "$1-$2-$3");
  const name = `obeyme-${stamp}.obk`;
  const tmp = join(DIR, `.tmp-${process.pid}.db`);
  rmSync(tmp, { force: true });
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  try {
    writeFileSync(join(DIR, name), sealBytes(gzipSync(readFileSync(tmp)), "backup"), { mode: 0o600 });
  } finally { rmSync(tmp, { force: true }); }
  for (const old of list().slice(KEEP)) rmSync(join(DIR, old.name), { force: true });
  const b = list().find((x) => x.name === name)!;
  issue({ kind: "backup.made", decision: "RECORD", reason: `Encrypted backup ${name} made (${by}).`, policy: "backup", detail: { name, size: b.size } });
  return b;
}

export function path(name: string): string | null {
  const DIR = dirOf();
  return NAME.test(name) && existsSync(join(DIR, name)) ? join(DIR, name) : null;
}

/** Makes a backup when the newest is older than the interval. */
export function due(): void {
  const hours = Number(process.env.OBEYME_BACKUP_HOURS ?? 24);
  if (!(hours > 0)) return;
  const newest = list()[0];
  if (!newest || Date.now() - Date.parse(newest.at) > hours * 3600_000) make();
}

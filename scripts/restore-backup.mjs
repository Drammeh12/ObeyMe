#!/usr/bin/env node
// Opens an ObeyMe backup and writes the database it contains:
//   OBEYME_DATA_KEY=... node scripts/restore-backup.mjs obeyme-2026-11-27T101500Z.obk restored.db
//   node scripts/restore-backup.mjs <backup> <out.db> <path to master.key>
// Then stop ObeyMe, put the restored file in the data directory as obeyme.db
// (with the same master key and receipt key), and start it again.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createDecipheriv } from "node:crypto";
import { gunzipSync } from "node:zlib";

const [file, out, keyFile] = process.argv.slice(2);
if (!file || !out) { console.error("Usage: node restore-backup.mjs <backup.obk> <out.db> [master.key]"); process.exit(2); }
if (existsSync(out)) { console.error(`${out} already exists; choose a new file name.`); process.exit(2); }
const b64 = (process.env.OBEYME_DATA_KEY || (keyFile ? readFileSync(keyFile, "utf8") : "")).trim();
if (!b64) { console.error("Set OBEYME_DATA_KEY, or give the path to master.key."); process.exit(2); }
const key = Buffer.from(b64, "base64");
const sealed = readFileSync(file);
if (sealed.subarray(0, 4).toString() !== "OBK1") { console.error("This is not an ObeyMe backup."); process.exit(1); }
try {
  const d = createDecipheriv("aes-256-gcm", key, sealed.subarray(4, 16));
  d.setAAD(Buffer.from("backup"));
  d.setAuthTag(sealed.subarray(16, 32));
  const db = gunzipSync(Buffer.concat([d.update(sealed.subarray(32)), d.final()]));
  writeFileSync(out, db, { mode: 0o600 });
  console.log(`OK: restored ${db.length.toLocaleString()} bytes to ${out}.`);
} catch {
  console.error("FAIL: wrong master key, or the backup was changed or damaged.");
  process.exit(1);
}

// Running it: encrypted backups that restore with the master key (and only with
// it), and changing a password, which ends the person's other sessions.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { startObeyMe, upstream, ready, client, ROOT } from "./helpers.ts";
import { codeFor, stepAt } from "../src/totp.ts";

const cleanup: (() => void)[] = [];
after(() => cleanup.forEach((f) => f()));

test("backups are sealed, kept, downloadable by managers, and restore only with the master key", async () => {
  const local = await upstream("Local");
  const om = await startObeyMe({ OBEYME_BACKUP_HOURS: "0" });
  cleanup.push(() => { om.stop(); local.close(); });
  const { owner } = await ready(om, local.url);
  const b = (await owner.call("/api/backups", "POST", {})).data.backup;
  assert.match(b.name, /^obeyme-.*\.obk$/);
  assert.equal((await owner.call("/api/backups")).data.backups[0].name, b.name);
  const r = await fetch(`${om.base}/api/backups/${b.name}`, { headers: { cookie: owner.cookie() } });
  const file = join(om.dataDir, "copy.obk");
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  assert.ok(!readFileSync(file).includes(Buffer.from("owner@kolabank.ng")), "the backup is encrypted");
  assert.equal((await fetch(`${om.base}/api/backups/../obeyme.db`, { headers: { cookie: owner.cookie() } })).status, 404);
  const out = join(om.dataDir, "restored.db");
  assert.match(execFileSync(process.execPath, [join(ROOT, "scripts/restore-backup.mjs"), file, out, join(om.dataDir, "master.key")], { encoding: "utf8" }), /^OK/);
  const db = new DatabaseSync(out);
  assert.equal((db.prepare("SELECT email FROM users").get() as any).email, "owner@kolabank.ng");
  db.close();
  const wrong = join(om.dataDir, "wrong.key");
  writeFileSync(wrong, randomBytes(32).toString("base64"));
  assert.throws(() => execFileSync(process.execPath, [join(ROOT, "scripts/restore-backup.mjs"), file, join(om.dataDir, "x.db"), wrong], { stdio: "pipe" }), /wrong master key/);
  assert.equal((await client(om.base).call("/api/backups")).status, 401);
});

test("changing a password checks the old one and ends other sessions", async () => {
  const local = await upstream("Local");
  const om = await startObeyMe();
  cleanup.push(() => { om.stop(); local.close(); });
  const owner = client(om.base);
  await owner.call("/api/setup", "POST", { code: "setup-code-for-tests", email: "owner@kolabank.ng", name: "Owner One", password: "Owner-Long-Password-1" });
  const secret = await owner.twoStep();
  const other = client(om.base);
  const login = await other.call("/api/login", "POST", { email: "owner@kolabank.ng", password: "Owner-Long-Password-1", code: codeFor(secret, stepAt() + 1) });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  assert.equal((await other.call("/api/me")).status, 200);
  assert.equal((await owner.call("/api/password", "POST", { current: "wrong-password-1234", password: "A-New-Long-Password-2" })).data.code, "bad_password");
  assert.equal((await owner.call("/api/password", "POST", { current: "Owner-Long-Password-1", password: "short" })).data.code, "weak_password");
  assert.equal((await owner.call("/api/password", "POST", { current: "Owner-Long-Password-1", password: "A-New-Long-Password-2" })).status, 200);
  assert.equal((await owner.call("/api/me")).status, 200, "this session stays");
  assert.equal((await other.call("/api/me")).status, 401, "the other session ended");
  assert.equal((await client(om.base).call("/api/login", "POST", { email: "owner@kolabank.ng", password: "Owner-Long-Password-1", code: "123456" })).data.code, "bad_login");
});

// Removing old hosted accounts once: kept accounts stay whole, the rest move to removed/, the word is remembered.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startObeyMe, client } from "./helpers.ts";

const D = mkdtempSync(join(tmpdir(), "obeyme-reset-"));
const running: { stop: () => void }[] = [];
after(() => { for (const o of running) o.stop(); rmSync(D, { recursive: true, force: true }); });
const boot = async (env: Record<string, string> = {}) => { const o = await startObeyMe({ OBEYME_DATA_DIR: D, OBEYME_HOSTED: "1", ...env }); running.push(o); return o; };
const stop = async (o: { proc: any }) => { o.proc.kill(); await new Promise((r) => setTimeout(r, 400)); };
const signup = (base: string, email: string, name: string) => client(base).call("/api/setup", "POST", { email, name, password: `${name}-Long-Password-1` });
const login = (base: string, email: string, name: string) => client(base).call("/api/login", "POST", { email, password: `${name}-Long-Password-1` });

test("reset once: keeps the listed account, removes the rest, and does not repeat", async () => {
  let om = await boot();
  for (const [e, n] of [["saleem@bashcloud.io", "Saleem"], ["old1@example.com", "Oldone"], ["old2@example.com", "Oldtwo"]]) assert.equal((await signup(om.base, e, n)).status, 200);
  await stop(om);

  om = await boot({ OBEYME_RESET_ONCE: "clean-2026-12", OBEYME_RESET_KEEP: "Saleem@bashcloud.io" });
  assert.notEqual((await login(om.base, "saleem@bashcloud.io", "Saleem")).status, 401, "the kept account can still sign in");
  assert.equal((await login(om.base, "old1@example.com", "Oldone")).status, 401, "a removed account cannot");
  assert.equal((await signup(om.base, "old1@example.com", "Oldone")).status, 200, "its email is free to sign up again");
  const removedDir = join(D, "removed");
  assert.ok(existsSync(removedDir));
  const batch = readdirSync(removedDir);
  assert.equal(batch.length, 1);
  assert.equal(readdirSync(join(removedDir, batch[0])).filter((f) => f.startsWith("sp_")).length, 2, "two old companies kept aside, not deleted");
  await stop(om);

  // Same word again: nothing more is removed, including the account made after the reset.
  om = await boot({ OBEYME_RESET_ONCE: "clean-2026-12", OBEYME_RESET_KEEP: "saleem@bashcloud.io" });
  assert.notEqual((await login(om.base, "old1@example.com", "Oldone")).status, 401, "the new sign-up survives a restart");
  assert.equal(readdirSync(removedDir).length, 1);
});

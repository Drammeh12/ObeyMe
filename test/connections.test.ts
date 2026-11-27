// The link to Lucent Shield, tested against a real Lucent Shield server when
// its code is next to this repository (../lucent-shield) and tsx is installed:
// someone guessing agent keys at ObeyMe becomes an incident in Lucent Shield.
// It also checks that ObeyMe starts the way Bash Cloud starts a Node.js app.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startObeyMe, agentClient, ROOT } from "./helpers.ts";

const LS = process.env.LUCENT_SHIELD_DIR || join(ROOT, "..", "lucent-shield");
let tsx = "";
try { tsx = execFileSync("sh", ["-c", "command -v tsx"], { encoding: "utf8" }).trim(); } catch { /* not installed */ }

test("starts the way Bash Cloud starts it: npm start, its PORT, and its persistent disk", async () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.match(pkg.scripts.start, /src\/server\.ts/);
  assert.match(pkg.engines.node, /22/);
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0, "no packages to install");
  const disk = mkdtempSync(join(tmpdir(), "bcdisk-"));
  const port = 20000 + Math.floor(Math.random() * 30000);
  const env = { ...process.env, PORT: String(port), BASHCLOUD_DISK_PATH: disk, TRUST_PROXY: "1" } as NodeJS.ProcessEnv;
  delete env.OBEYME_DATA_DIR;
  const p = spawn("npm", ["start", "--silent"], { cwd: ROOT, env, stdio: "ignore" });
  try {
    let ok = false;
    for (let i = 0; i < 80 && !ok; i++) { try { ok = (await fetch(`http://127.0.0.1:${port}/health`)).ok; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    assert.ok(ok);
    assert.ok(existsSync(join(disk, "obeyme.db")), "data lives on Bash Cloud's disk, so it survives redeploys");
  } finally { p.kill(); rmSync(disk, { recursive: true, force: true }); }
});

test("key guessing at ObeyMe becomes an incident in Lucent Shield", { skip: !existsSync(join(LS, "src/server/server.ts")) || !tsx ? "Lucent Shield's code or tsx is not on this machine" : false, timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "ls-"));
  const port = 20000 + Math.floor(Math.random() * 30000), base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), LUCENT_DATA_DIR: dir, LUCENT_TICK_MS: "3600000", LUCENT_REQUIRE_2FA: "0" } as NodeJS.ProcessEnv;
  delete env.LUCENT_LIMITS;
  const ls = spawn(tsx, [join(LS, "src/server/server.ts")], { env, stdio: "ignore" });
  let om: Awaited<ReturnType<typeof startObeyMe>> | null = null;
  try {
    for (let i = 0; i < 100; i++) { try { await fetch(base + "/api/auth"); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    let cookie = "";
    const call = async (path: string, method = "GET", body?: unknown) => {
      const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const set = r.headers.get("set-cookie"); if (set) cookie = set.split(";")[0];
      return r.json() as Promise<any>;
    };
    await call("/api/signup", "POST", { name: "Amaka", email: "amaka@kolabank.ng", password: "Amaka-Long-Password-1" });
    const asset = (await call("/api/assets", "POST", { name: "obeyme-gateway", kind: "repo", target: "https://github.com/Drammeh12/ObeyMe", authorized: true })).asset;
    const key = (await call(`/api/v1/assets/${asset.id}/app-key`, "POST", {})).key;
    assert.match(key, /^lsk_/);

    om = await startObeyMe({ LUCENT_SHIELD_URL: base, LUCENT_SHIELD_APP_KEY: key, LUCENT_SHIELD_FLUSH_SECONDS: "5" });
    for (let i = 0; i < 25; i++) await agentClient(om.base, "om_agent_" + String(i).padStart(43, "x"))("/v1/models");
    let titles: string[] = [];
    for (let i = 0; i < 40 && !titles.length; i++) {
      await new Promise((r) => setTimeout(r, 500));
      titles = (await call("/api/v1/incidents?status=all")).incidents.map((x: any) => x.diagnosis.title);
    }
    assert.ok(titles.some((t) => /obeyme-gateway/.test(t)), titles.join(" | ") || "no incident");
  } finally { om?.stop(); ls.kill(); rmSync(dir, { recursive: true, force: true }); }
});

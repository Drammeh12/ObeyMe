// The Readiness Check: a review of the installation tied to Nigerian rules,
// and AI used around ObeyMe found in a network log that is never stored.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startObeyMe, upstream, ready } from "./helpers.ts";

const cleanup: (() => void)[] = [];
after(() => cleanup.forEach((f) => f()));

test("readiness: findings with fixes and rules, and AI found in a log that is not kept", async () => {
  const local = await upstream("Local");
  const om = await startObeyMe({ OBEYME_BACKUP_HOURS: "0" });
  cleanup.push(() => { om.stop(); local.close(); });
  const { owner, me } = await ready(om, local.url, "outside", 1);
  const ag = (await owner.call("/api/agents", "POST", { name: "Payer", ownerId: me.id, level: 3 })).data;
  const tool = (await owner.call("/api/tools", "POST", { name: "payments.transfer", url: "http://127.0.0.1:9/hook", money: true })).data.tool;
  await owner.call(`/api/agents/${ag.agent.id}/grants`, "PUT", { toolId: tool.id, mode: "allow" });

  let rep = (await owner.call("/api/readiness")).data;
  const ids = rep.findings.map((f: any) => f.id);
  assert.ok(ids.includes(`unlimited-${ag.agent.id}-${tool.id}`), "an agent that can move any amount alone");
  assert.ok(ids.includes(`no-route-${ag.agent.id}`), "a Level 3 agent with nowhere to send its data");
  assert.ok(ids.includes("location-unknown") && ids.includes("no-local") && ids.includes("master-key") && ids.includes("backup"));
  assert.equal(rep.findings[0].severity, "high", "most serious first");
  const unlimited = rep.findings.find((f: any) => f.id.startsWith("unlimited-"));
  assert.match(unlimited.rule, /CBN/);
  assert.match(rep.note, /not a legal opinion/);
  assert.equal(rep.findings.find((f: any) => f.id === "receipts").severity, "good");

  const log = [
    "1732700000.123 10.0.0.15 TCP_TUNNEL/200 CONNECT chatgpt.com:443 secret-marker-777",
    "1732700001.456 10.0.0.15 TCP_TUNNEL/200 CONNECT api.openai.com:443",
    "1732700002.789 10.0.0.22 TCP_TUNNEL/200 CONNECT claude.ai:443",
    "Nov 27 10:00:01 dnsmasq[1]: query[A] gemini.google.com from 10.0.0.31",
    "Nov 27 10:00:02 dnsmasq[1]: query[A] api.groq.com from 10.0.0.31",
    "Nov 27 10:00:03 dnsmasq[1]: query[A] openrouter.ai from 10.0.0.33",
    "1732700003.000 10.0.0.40 TCP_TUNNEL/200 CONNECT www.cbn.gov.ng:443",
  ].join("\n");
  rep = (await owner.call("/api/readiness/scan", "POST", { log })).data;
  assert.equal(rep.scan.lines, 7);
  assert.equal(rep.scan.matched, 6);
  assert.ok(rep.scan.services.some((s: any) => s.service === "Groq") && rep.scan.services.some((s: any) => s.service === "OpenRouter"));
  const openai = rep.scan.services.find((s: any) => s.service === "OpenAI and ChatGPT");
  assert.deepEqual([openai.requests, openai.sources, openai.top[0].source], [2, 1, "10.0.0.15"]);
  assert.equal(rep.findings[0].id, "shadow-ai");
  const db = new DatabaseSync(join(om.dataDir, "obeyme.db"));
  const everything = JSON.stringify([db.prepare("SELECT * FROM settings").all(), db.prepare("SELECT body FROM receipts").all()]);
  db.close();
  assert.ok(!everything.includes("secret-marker-777") && !everything.includes("cbn.gov.ng"), "the log itself is not stored");
  assert.equal((await owner.call("/api/readiness/scan", "POST", { log: "" })).data.code, "no_log");
});

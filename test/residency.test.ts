// The Data Residency Report: worked out from the signed receipts, for one period, and signed into a receipt.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { startObeyMe, upstream, client, agentClient } from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
after(async () => { for (const f of cleanup) await f(); });

test("residency: where each request went, nothing sensitive abroad, masking counted, and a signed copy", async () => {
  const local = await upstream("Local"), foreign = await upstream("Foreign");
  const om = await startObeyMe({ OBEYME_BACKUP_HOURS: "0" });
  cleanup.push(() => om.stop(), () => local.close(), () => foreign.close());
  const owner = client(om.base);
  await owner.call("/api/setup", "POST", { code: "setup-code-for-tests", email: "amaka@kolabank.ng", name: "Amaka Obi", password: "Amaka-Long-Password-1" });
  await owner.twoStep();
  const fp = (await owner.call("/api/providers", "POST", { name: "Foreign", baseUrl: foreign.url, location: "outside", maxLevel: 1 })).data.provider;
  const lp = (await owner.call("/api/providers", "POST", { name: "Local", baseUrl: local.url, location: "on_premises", maxLevel: 4 })).data.provider;
  await owner.call("/api/models", "POST", { alias: "assistant", providerId: fp.id, upstream: "f", priority: 1 });
  await owner.call("/api/models", "POST", { alias: "assistant", providerId: lp.id, upstream: "l", priority: 2 });
  await owner.call("/api/models", "POST", { alias: "foreign-only", providerId: fp.id, upstream: "f", priority: 1 });
  const me = (await owner.call("/api/me")).data.user;
  const mk = async (name: string, level: number, sensitive = "block") => (await owner.call("/api/agents", "POST", { name, ownerId: me.id, department: "Ops", purpose: "Tests", level, sensitive })).data.key;
  const pub = agentClient(om.base, await mk("Public", 1)), rec = agentClient(om.base, await mk("Records", 3)), hide = agentClient(om.base, await mk("Hider", 1, "redact"));
  const ask = (c: typeof pub, model: string, content: string) => c("/v1/chat/completions", "POST", { model, messages: [{ role: "user", content }] });

  assert.equal((await ask(pub, "assistant", "Summarise the loan policy.")).status, 200);           // Level 1, abroad
  assert.equal((await ask(rec, "assistant", "Customer file review.")).status, 200);                 // Level 3, on premises
  assert.equal((await ask(pub, "foreign-only", "Check BVN 22123456789 please.")).status, 403);     // Level 3 detected, refused
  assert.equal((await ask(hide, "foreign-only", "Call 08031234567 about the loan.")).status, 200); // phone hidden, then abroad

  let r = (await owner.call("/api/residency")).data;
  assert.equal(r.ai.total, 4);
  assert.equal(r.ai.sent, 3);
  assert.equal(r.ai.refused, 1);
  assert.equal(r.breaches.length, 0, "nothing at Level 3 or 4 was processed abroad");
  assert.equal(r.ok, true);
  assert.match(r.statement, /No Level 3 or Level 4 data was processed outside Nigeria/);
  assert.equal(r.ai.byLevel[1]["Outside the country"] + r.ai.byLevel[2]["Outside the country"], 2);
  assert.equal(r.ai.byLevel[3]["On your own premises"], 1);
  assert.equal(r.ai.byLevel[3]["Not sent"], 1);
  assert.equal(r.ai.masked, 1);
  assert.ok(r.masked.some((m: any) => m.type === "phone"), "the hidden phone number is counted");
  assert.equal(r.receipts.chainOk, true);
  assert.match(r.hash, /^[0-9a-f]{64}$/);
  assert.match(r.note, /not a legal opinion/);

  // A period with nothing in it, and a bad period.
  const empty = (await owner.call("/api/residency?from=2020-01-01&to=2020-01-31")).data;
  assert.equal(empty.ai.total, 0);
  assert.match(empty.statement, /No AI requests/);
  assert.equal((await owner.call("/api/residency?from=2026-02-01&to=2026-01-01")).data.code, "bad_period");

  // Signing writes the summary and its fingerprint into a receipt.
  const signed = (await owner.call("/api/residency", "POST", {})).data;
  assert.ok(signed.signed.receipt);
  const rc = (await owner.call(`/api/receipts/${signed.signed.receipt}`)).data.receipt;
  assert.equal(rc.body.kind, "report.residency");
  assert.equal(rc.body.detail.reportHash, signed.hash);
  assert.equal(rc.body.detail.breaches, 0);

  // An agent key cannot read the report.
  assert.notEqual((await pub("/api/residency")).status, 200);
});

// Country rule packs: Nigeria by default, General for any country. Changing the pack changes words, rules and
// currency, never stored providers or receipts, and the change is a signed receipt.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { startObeyMe, upstream, client, agentClient } from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
after(async () => { for (const f of cleanup) await f(); });

test("packs: Nigeria by default, switch to General, old receipts still counted, change recorded", async () => {
  const foreign = await upstream("Foreign");
  const om = await startObeyMe({ OBEYME_BACKUP_HOURS: "0" });
  cleanup.push(() => om.stop(), () => foreign.close());
  const owner = client(om.base);
  await owner.call("/api/setup", "POST", { code: "setup-code-for-tests", email: "ada@example.com", name: "Ada Lovelace", password: "Ada-Long-Password-1" });
  await owner.twoStep();

  // Default: Nigeria.
  let st = (await owner.call("/api/state")).data;
  assert.equal(st.rules.id, "ng");
  assert.equal(st.rules.outText, "Outside Nigeria");
  assert.ok(st.rules.choices.some((c: any) => c.id === "general"));
  let bad = await owner.call("/api/providers", "POST", { name: "Abroad", baseUrl: foreign.url, location: "outside", maxLevel: 2 });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /NITDA's authorisation/);

  // A request abroad under the Nigeria pack writes "Outside Nigeria" into its receipt.
  const fp = (await owner.call("/api/providers", "POST", { name: "Abroad", baseUrl: foreign.url, location: "outside", maxLevel: 1 })).data.provider;
  await owner.call("/api/models", "POST", { alias: "assistant", providerId: fp.id, upstream: "f", priority: 1 });
  const me = (await owner.call("/api/me")).data.user;
  const key = (await owner.call("/api/agents", "POST", { name: "Helper", ownerId: me.id, department: "Ops", purpose: "Tests", level: 1 })).data.key;
  const agent = agentClient(om.base, key);
  const ask = () => agent("/v1/chat/completions", "POST", { model: "assistant", messages: [{ role: "user", content: "Summarise the travel policy." }] });
  let r = await ask();
  assert.equal(r.status, 200);
  assert.equal(r.data.obeyme.location, "Outside Nigeria");

  // An unknown pack is refused; General is accepted.
  assert.equal((await owner.call("/api/settings", "PUT", { rulesPack: "mars" })).status, 400);
  assert.equal((await owner.call("/api/settings", "PUT", { rulesPack: "general" })).status, 200);
  st = (await owner.call("/api/state")).data;
  assert.equal(st.rules.id, "general");
  assert.equal(st.rules.outText, "Outside your country");
  assert.equal(st.rules.currency.code, "USD");
  assert.equal((await owner.call("/api/settings")).data.rulesPack, "general");

  // Same provider, new words.
  r = await ask();
  assert.equal(r.status, 200);
  assert.equal(r.data.obeyme.location, "Outside your country");
  bad = await owner.call("/api/providers", "POST", { name: "Abroad 2", baseUrl: foreign.url, location: "outside", maxLevel: 2 });
  assert.match(bad.data.error, /written approval/);
  assert.doesNotMatch(bad.data.error, /NITDA|Nigeria/);

  // The report counts both receipts as abroad, whatever words they were written in, and names no Nigerian law.
  const rep = (await owner.call("/api/residency")).data;
  assert.equal(rep.ai.byLevel[1]["Outside the country"], 2);
  assert.equal(rep.rulesPack, "general");
  assert.match(rep.statement, /outside your country/);
  assert.ok(rep.rules.every((x: string) => !/NITDA|CBN/.test(x)));

  // Readiness findings point to the general rules.
  const ready = (await owner.call("/api/readiness")).data;
  assert.ok(ready.findings.every((f: any) => !/Nigeria|NITDA|naira/.test(`${f.title} ${f.seen} ${f.why} ${f.fix} ${f.rule ?? ""}`)));

  // The change is a receipt.
  const rc = (await owner.call("/api/receipts?limit=50")).data;
  const list = rc.receipts ?? rc.items ?? rc;
  assert.ok(JSON.stringify(list).includes("Country rules changed"));

  // And back to Nigeria.
  assert.equal((await owner.call("/api/settings", "PUT", { rulesPack: "ng" })).status, 200);
  assert.equal((await owner.call("/api/state")).data.rules.id, "ng");
});

// The pure parts: finding Nigerian identifiers, and the decision rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scan, levelOf, redact, summarise } from "../src/detect.ts";
import { decideAction, narrow, within, plan } from "../src/policy.ts";

test("detects BVN, NIN, phone, account, card and email; raises the level; hides them", () => {
  const text = "Customer BVN 22123456789, NIN 12345678901, phone 0803 123 4567 or +2348031234567, account no 0123456789, card 4111 1111 1111 1111, mail ada@bank.ng";
  const hits = scan(text);
  assert.deepEqual(summarise(hits).map((f) => `${f.type}:${f.count}`).sort(), ["account:1", "bvn:1", "card:1", "email:1", "nin:1", "phone:2"]);
  assert.equal(levelOf(hits), 3);
  const r = redact(text, hits);
  for (const leak of ["22123456789", "12345678901", "0803 123 4567", "0123456789", "4111 1111 1111 1111", "ada@bank.ng"]) assert.ok(!r.includes(leak), leak);
  assert.match(r, /\[BVN hidden\].*\[NIN hidden\]/);
  // Ordinary numbers are left alone.
  assert.equal(scan("We sold 12345678901 units? No: order 2024 had 1500 items, invoice 4111111111111112.").length, 0);
  assert.equal(levelOf(scan("Summarise this policy document.")), 1);
  assert.equal(levelOf(scan("Call me on 08031234567")), 2);
});

const g = (mode: any, autoLimit: number | null = null, oneLimit: number | null = null, money = true) => ({ toolId: "t", tool: "payments", money, mode, autoLimit, oneLimit });

test("maker-checker limits in naira", () => {
  const pay = g("allow", 500_000, 5_000_000);
  assert.equal(decideAction(pay, 100_000).decision, "ALLOW");
  const one = decideAction(pay, 2_000_000);
  assert.ok(one.decision === "REQUIRE_APPROVAL" && one.approvers === 1);
  const two = decideAction(pay, 8_000_000);
  assert.ok(two.decision === "REQUIRE_APPROVAL" && two.approvers === 2);
  assert.equal(decideAction(pay, null).decision, "DENY", "money tools need an amount");
  assert.equal(decideAction(null, 1).decision, "DENY", "no grant, no action");
  assert.equal(decideAction(g("deny"), 1).decision, "DENY");
  const email = decideAction(g("approve", null, null, false), null);
  assert.ok(email.decision === "REQUIRE_APPROVAL" && email.approvers === 1);
});

test("delegation can only narrow", () => {
  const mine = g("allow", 500_000, 5_000_000);
  assert.ok(within(mine, { mode: "allow", autoLimit: 100_000, oneLimit: 1_000_000 }));
  assert.ok(!within(mine, { mode: "allow", autoLimit: 900_000, oneLimit: 1_000_000 }), "more money than it has");
  assert.ok(!within(g("approve"), { mode: "allow", autoLimit: null, oneLimit: null }), "acting alone where it needs approval");
  assert.ok(!within(mine, { mode: "allow", autoLimit: null, oneLimit: null }), "no limit is more than a limit");
  const n = narrow(mine, { mode: "approve", autoLimit: 1_000_000, oneLimit: 2_000_000 });
  assert.deepEqual([n.mode, n.autoLimit, n.oneLimit], ["approve", 500_000, 2_000_000]);
});

test("routing by data level never picks a provider that may not receive the data", () => {
  const ps: any[] = [
    { id: "f", name: "Foreign", enabled: true, maxLevel: 1, location: "outside" },
    { id: "l", name: "Local", enabled: true, maxLevel: 4, location: "on_premises" },
  ];
  const ms: any[] = [{ id: "m1", alias: "chat", providerId: "f", upstream: "x", priority: 1 }, { id: "m2", alias: "chat", providerId: "l", upstream: "y", priority: 2 }];
  const agent: any = { level: 1, sensitive: "block", models: [] };
  assert.deepEqual(plan(agent, "chat", 1, ms, ps).attempts.map((a) => a.provider.name), ["Foreign", "Local"]);
  assert.deepEqual(plan(agent, "chat", 3, ms, ps).attempts.map((a) => a.provider.name), ["Local"], "Level 3 content skips the foreign provider");
  const redacting = plan({ ...agent, sensitive: "redact" }, "chat", 3, ms, ps);
  assert.deepEqual(redacting.attempts.map((a) => `${a.provider.name}:${a.redact}`), ["Foreign:true", "Local:false"]);
  assert.equal(plan({ ...agent, level: 3, sensitive: "redact" }, "chat", 3, ms, ps).attempts.length, 1, "hiding identifiers never lowers the agent's own level");
  assert.equal(plan(agent, "chat", 3, ms.slice(0, 1), ps).attempts.length, 0);
});

test("masking: placeholders out, real values back", async () => {
  const { Masker, scanWith } = await import("../src/detect.ts");
  const m = new Masker([{ term: "Ade Stores", tag: "customer" }, { term: "Ade", tag: "person" }]);
  const out = m.mask("Ade Stores (account 0123456789) and ADE STORES again; Ade alone; BVN 22123456789.");
  assert.equal(out, "[CUSTOMER_1] (account [ACCOUNT_1]) and [CUSTOMER_1] again; [PERSON_1] alone; BVN [BVN_1].");
  assert.equal(m.restore("Dear CUSTOMER_1, [PERSON_1] and [BVN_1]; COVID_19 stays."), "Dear Ade Stores, Ade and 22123456789; COVID_19 stays.");
  assert.equal(scanWith("Adeola and Ade Storesmith", [{ term: "Ade Stores", tag: "customer" }]).length, 0, "only whole words");
  assert.equal(scanWith("Adeola came", [{ term: "Ade", tag: "person" }]).length, 0, "not inside a longer word");
});

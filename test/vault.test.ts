// The Vault, end to end: identifiers become tokens that keep their shape, the same value always gets the
// same token, only allowed agents turn tokens back, data sent to an outside service is tokenized on the
// way out (and restored in the answer when allowed), every step has a receipt, and an installation outside
// Nigeria refuses to keep Level 3 values.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { startObeyMe, upstream, agentClient, ready, type Upstream } from "./helpers.ts";

let om: Awaited<ReturnType<typeof startObeyMe>>, local: Upstream;
let crm: { url: string; got: any[]; close: () => Promise<void> };
before(async () => {
  local = await upstream("Local");
  om = await startObeyMe();
  const got: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    got.push({ body, headers: req.headers });
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ saved: true, customer: body.customer, note: `Welcome ${body.customer?.full_name}` }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  crm = { url: `http://127.0.0.1:${(server.address() as any).port}/contacts`, got, close: () => new Promise<void>((r) => server.close(() => r())) };
});
after(async () => { om?.stop(); await local?.close(); await crm?.close(); });

test("Vault: tokenize, detokenize, forward, permissions and receipts", async () => {
  const { owner, me } = await ready(om, local.url);
  await owner.call("/api/settings", "PUT", { sensitiveWords: [{ term: "Ade Stores", tag: "customer" }] });

  const mk = async (name: string, vault: string) => (await owner.call("/api/agents", "POST", { name, ownerId: me.id, level: 3, vault })).data;
  const none = agentClient(om.base, (await mk("No Vault", "none")).key);
  const tok = agentClient(om.base, (await mk("CRM Sync", "tokenize")).key);
  const full = await mk("Back Office", "detokenize");
  assert.equal(full.agent.vault, "detokenize");
  const back = agentClient(om.base, full.key);

  // No access: refused, with a receipt.
  const refused = await none("/v1/vault/tokenize", "POST", { text: "BVN 22123456789" });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.error.code, "vault_not_allowed");
  assert.ok(refused.receipt);

  // Text: every identifier becomes a token that keeps its shape.
  const text = "Customer Ade Stores, BVN 22123456789, phone 0803 123 4567, email ade@stores.ng, card 4111 1111 1111 1111, account number 0123456789.";
  const t1 = await tok("/v1/vault/tokenize", "POST", { text });
  assert.equal(t1.status, 200, JSON.stringify(t1.data));
  const out: string = t1.data.text;
  for (const real of ["Ade Stores", "22123456789", "0803 123 4567", "ade@stores.ng", "4111 1111 1111 1111", "0123456789"]) assert.ok(!out.includes(real), `${real} must not appear: ${out}`);
  assert.match(out, /BVN 99\d{9}/);
  assert.match(out, /phone 0990\d{7}/);
  assert.match(out, /tok-[0-9a-f]{10}@token\.invalid/);
  assert.match(out, /card 9999\d{8}1111/, "cards keep their last four");
  assert.match(out, /account number 99\d{8}/);
  assert.match(out, /Customer CUSTOMER-[A-Z2-9]{8}/);
  assert.equal(t1.data.newTokens, 6);
  assert.ok(t1.receipt);

  // Card tokens never pass the card check, so they can't be used as cards.
  const card = /card (9999\d{12})/.exec(out)![1];
  let sum = 0, alt = false;
  for (let i = card.length - 1; i >= 0; i--) { let n = Number(card[i]); if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; }
  assert.notEqual(sum % 10, 0);

  // Same value, same token; tokens are not tokenized again.
  const t2 = await tok("/v1/vault/tokenize", "POST", { text: "BVN 22123456789 again" });
  assert.equal(/99\d{9}/.exec(t2.data.text)![0], /BVN (99\d{9})/.exec(out)![1]);
  assert.equal(t2.data.newTokens, 0);
  const t3 = await tok("/v1/vault/tokenize", "POST", { text: out });
  assert.equal(t3.data.text, out, "tokenizing tokenized text changes nothing");

  // JSON with fields named for values the scanner can't spot alone, like names.
  const j = await tok("/v1/vault/tokenize", "POST", { data: { customer: { full_name: "Chiamaka Eze", bvn: "22987654321", notes: ["call 08091234567"] }, amount: 5000 }, fields: { full_name: "name" } });
  assert.equal(j.status, 200, JSON.stringify(j.data));
  assert.match(j.data.data.customer.full_name, /^NAME-[A-Z2-9]{8}$/);
  assert.match(j.data.data.customer.bvn, /^99\d{9}$/);
  assert.match(j.data.data.customer.notes[0], /^call 0990\d{7}$/);
  assert.equal(j.data.data.amount, 5000);
  assert.equal((await tok("/v1/vault/tokenize", "POST", { data: {}, fields: { x: "passport" } })).status, 400);

  // Only agents allowed to may turn tokens back.
  const nope = await tok("/v1/vault/detokenize", "POST", { text: out });
  assert.equal(nope.status, 403);
  assert.equal(nope.data.error.code, "detokenize_not_allowed");
  const d = await back("/v1/vault/detokenize", "POST", { text: out });
  assert.equal(d.status, 200);
  assert.equal(d.data.text, text.replace("0803 123 4567", "0803 123 4567"));
  assert.equal(d.data.restored, 6);
  const dj = await back("/v1/vault/detokenize", "POST", { data: j.data.data });
  assert.equal(dj.data.data.customer.full_name, "Chiamaka Eze");
  assert.equal(dj.data.data.customer.notes[0], "call 08091234567");

  // Forward to an outside service: tokenized on the way out, real values back in the answer when allowed.
  const dest = await owner.call("/api/vault/destinations", "POST", { name: "crm", url: crm.url, location: "outside", headers: { Authorization: "Bearer crm-secret" }, restore: true });
  assert.equal(dest.status, 201, JSON.stringify(dest.data));
  assert.ok(!JSON.stringify((await owner.call("/api/vault")).data).includes("crm-secret"), "destination headers never come back");
  const payload = { data: { customer: { full_name: "Chiamaka Eze", bvn: "22987654321" } }, fields: { full_name: "name" } };
  const f1 = await tok("/v1/vault/forward/crm", "POST", payload);
  assert.equal(f1.status, 201);
  const sent = crm.got[0];
  assert.equal(sent.headers.authorization, "Bearer crm-secret");
  assert.ok(!JSON.stringify(sent.body).includes("Chiamaka") && !JSON.stringify(sent.body).includes("22987654321"), "the outside service sees tokens only");
  assert.match(f1.data.note, /Welcome NAME-/, "an agent without detokenize gets tokens back");
  const f2 = await back("/v1/vault/forward/crm", "POST", payload);
  assert.equal(f2.data.note, "Welcome Chiamaka Eze", "an agent allowed to detokenize gets real values back");
  assert.equal((await back("/v1/vault/forward/nowhere", "POST", payload)).status, 404);

  // The console: stats, trying it, and receipts for every step.
  const v = (await owner.call("/api/vault")).data;
  assert.ok(v.tokens >= 8);
  assert.equal(v.canKeepLevel3, true);
  const tryIt = (await owner.call("/api/vault/try", "POST", { text: "NIN 12345678901 for the national identity check" })).data;
  assert.match(tryIt.text, /NIN 99\d{9}/);
  const kinds = (await owner.call("/api/receipts?limit=100")).data.receipts.map((r: any) => r.body.kind);
  for (const k of ["vault.refused", "vault.tokenize", "vault.detokenize", "vault.forward", "vault.destination-added", "vault.try"]) assert.ok(kinds.includes(k), `receipt ${k}`);

  // The database never holds a real value in the clear.
  const db = new DatabaseSync(join(om.dataDir, "obeyme.db"));
  const dump = JSON.stringify(db.prepare("SELECT * FROM vault_tokens").all());
  db.close();
  for (const real of ["22123456789", "Chiamaka", "ade@stores.ng", "4111"]) assert.ok(!dump.includes(real), `${real} is sealed`);
});

test("Vault: an installation outside Nigeria will not keep Level 3 values", async () => {
  const out = await startObeyMe({ OBEYME_LOCATION: "outside" });
  try {
    const l2 = await upstream("Abroad");
    const { owner, me } = await ready(out, l2.url, "outside", 1);
    const a = (await owner.call("/api/agents", "POST", { name: "Abroad Sync", ownerId: me.id, level: 1, vault: "tokenize" })).data;
    const call = agentClient(out.base, a.key);
    const r = await call("/v1/vault/tokenize", "POST", { text: "BVN 22123456789" });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, "level_not_allowed_here");
    assert.equal((await owner.call("/api/vault")).data.canKeepLevel3, false);
    await l2.close();
  } finally { out.stop(); }
});

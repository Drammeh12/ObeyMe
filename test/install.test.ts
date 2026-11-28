// The Nigeria installation starts a local model (Ollama) next to ObeyMe and
// tells ObeyMe where it is. ObeyMe connects it by itself, as "assistant", in
// Nigeria, up to Level 4, so a BVN can be answered without leaving the server.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startObeyMe, upstream, client, agentClient } from "./helpers.ts";

let model: Awaited<ReturnType<typeof upstream>>;
let om: Awaited<ReturnType<typeof startObeyMe>>;
before(async () => {
  model = await upstream("qwen");
  om = await startObeyMe({ OBEYME_LOCAL_MODEL_URL: model.url, OBEYME_LOCAL_MODEL: "qwen2.5:1.5b", OBEYME_LOCATION: "nigeria", OBEYME_PLACE: "Lagos" });
});
after(async () => { om?.stop(); await model?.close(); });

test("the local model is connected by itself and answers Level 3 data in Nigeria", async () => {
  const owner = client(om.base);
  await owner.call("/api/setup", "POST", { code: "setup-code-for-tests", email: "owner@kolabank.ng", name: "Owner One", password: "Owner-Long-Password-1" });
  await owner.twoStep();
  const me = (await owner.call("/api/me")).data.user;
  const ps = (await owner.call("/api/providers")).data;
  assert.equal(ps.providers.length, 1, "only the local model");
  const local = ps.providers.find((p: any) => p.name === "Local model (qwen2.5:1.5b)");
  assert.ok(local, "connected at start");
  assert.equal(local.location, "nigeria");
  assert.equal(local.maxLevel, 4);
  assert.ok(ps.models.some((m: any) => m.alias === "assistant" && m.providerId === local.id && m.upstream === "qwen2.5:1.5b"));
  const ag = (await owner.call("/api/agents", "POST", { name: "Teller", ownerId: me.id, department: "Ops", purpose: "Tests", level: 3 })).data;
  const r = await agentClient(om.base, ag.key)("/v1/chat/completions", "POST", { model: "assistant", messages: [{ role: "user", content: "Check BVN 22145678901" }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(model.received.some((x) => x.body.model === "qwen2.5:1.5b"), "the request went to the local model");
});

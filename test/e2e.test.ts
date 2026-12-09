// The whole product, end to end, against a real server: setup and two-step
// login, data-level routing between a local and a foreign provider, hiding
// identifiers, failing closed, agent permissions with maker-checker approvals
// in naira, delegation, pause and revoke, the kill switch, and receipts that
// an auditor can check offline.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startObeyMe, upstream, toolServer, client, agentClient, ROOT, type Upstream } from "./helpers.ts";

let om: Awaited<ReturnType<typeof startObeyMe>>, local: Upstream, foreign: Upstream, tools: Awaited<ReturnType<typeof toolServer>>;
before(async () => { local = await upstream("Local"); foreign = await upstream("Foreign"); tools = await toolServer(); om = await startObeyMe(); });
after(async () => { om?.stop(); await local?.close(); await foreign?.close(); await tools?.close(); });

test("ObeyMe end to end", async () => {
  const owner = client(om.base);
  // ---- setup: only with the code, and nothing works before two-step login ----
  assert.equal((await owner.call("/api/setup", "POST", { code: "wrong", email: "amaka@kolabank.ng", name: "Amaka Obi", password: "Amaka-Long-Password-1" })).status, 403);
  assert.equal((await owner.call("/api/setup", "POST", { code: "setup-code-for-tests", email: "amaka@kolabank.ng", name: "Amaka Obi", password: "Amaka-Long-Password-1" })).status, 200);
  assert.equal((await owner.call("/api/overview")).data.code, "two_step_required");
  await owner.twoStep();
  assert.equal((await owner.call("/api/overview")).status, 200);
  assert.equal((await client(om.base).call("/api/setup", "POST", { code: "setup-code-for-tests", email: "x@y.ng", name: "Xx", password: "Another-Long-Password-1" })).status, 409, "only one first owner");

  // ---- providers: the rules on where data may go ----
  assert.equal((await owner.call("/api/providers", "POST", { name: "Foreign", baseUrl: foreign.url, location: "outside", maxLevel: 3, apiKey: "sk-foreign" })).data.code, "level_too_high");
  assert.equal((await owner.call("/api/providers", "POST", { name: "Foreign", baseUrl: foreign.url, location: "outside", maxLevel: 2, apiKey: "sk-foreign" })).data.code, "authorisation_needed");
  assert.equal((await owner.call("/api/providers", "POST", { name: "Meta", baseUrl: "http://169.254.169.254/v1", location: "on_premises", maxLevel: 4 })).data.code, "blocked_url");
  const fp = (await owner.call("/api/providers", "POST", { name: "Foreign", baseUrl: foreign.url, location: "outside", maxLevel: 1, apiKey: "sk-foreign" })).data.provider;
  const lp = (await owner.call("/api/providers", "POST", { name: "Local", baseUrl: local.url, location: "on_premises", maxLevel: 4 })).data.provider;
  assert.ok(!JSON.stringify((await owner.call("/api/providers")).data).includes("sk-foreign"), "provider keys never come back");
  assert.equal((await owner.call(`/api/providers/${lp.id}/test`, "POST", {})).data.ok, true);
  for (const [alias, provider, priority] of [["assistant", fp.id, 1], ["assistant", lp.id, 2], ["foreign-only", fp.id, 1]] as const) {
    assert.equal((await owner.call("/api/models", "POST", { alias, providerId: provider, upstream: `${alias}-up`, priority })).status, 201);
  }

  // ---- agents ----
  const me = (await owner.call("/api/me")).data.user;
  const mk = async (name: string, level: number, sensitive = "block") => (await owner.call("/api/agents", "POST", { name, ownerId: me.id, department: "Credit", purpose: "Tests", level, sensitive })).data;
  const loan = await mk("Loan Assistant", 1), hider = await mk("Summariser", 1, "redact"), secret = await mk("Records Agent", 3), helper = await mk("Payments Helper", 1);
  assert.match(loan.key, /^om_agent_/);
  const db = new DatabaseSync(join(om.dataDir, "obeyme.db"));
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM agents").all()).includes(loan.key), "only a hash of the key is stored");
  const A = agentClient(om.base, loan.key), H = agentClient(om.base, hider.key), S = agentClient(om.base, secret.key), D = agentClient(om.base, helper.key);
  assert.equal((await agentClient(om.base, "om_agent_" + "x".repeat(43))("/v1/models")).status, 401);
  const listed = (await A("/v1/models")).data.data.map((m: any) => m.id).sort();
  assert.deepEqual(listed, ["assistant", "foreign-only"]);

  // ---- routing by data level ----
  const ask = (c: typeof A, model: string, content: string) => c("/v1/chat/completions", "POST", { model, messages: [{ role: "user", content }] });
  let r: any = await ask(A, "assistant", "Summarise our loan policy.");
  assert.equal(r.status, 200);
  assert.match(r.data.choices[0].message.content, /^Foreign answered/);
  assert.equal(r.data.model, "assistant");
  assert.equal(r.data.obeyme.location, "Outside Nigeria");
  assert.equal(foreign.received.at(-1).auth, "Bearer sk-foreign", "the provider key is added by ObeyMe");
  assert.ok(r.receipt?.startsWith("rcp_"));

  const before1 = foreign.received.length;
  r = await ask(A, "assistant", "Check the customer with BVN 22123456789 and account number 0123456789.");
  assert.equal(r.status, 200);
  assert.match(r.data.choices[0].message.content, /^Local answered/, "Level 3 content goes to the local model");
  assert.equal(r.data.obeyme.level, 3);
  assert.equal(foreign.received.length, before1, "the foreign provider received nothing");

  r = await ask(A, "foreign-only", "BVN 22123456789 please");
  assert.equal(r.status, 403);
  assert.equal(r.data.error.code, "no_allowed_route");
  assert.match(r.data.error.message, /BVN/);
  assert.equal(foreign.received.length, before1, "refused means nothing sent");

  r = await ask(H, "foreign-only", "Write to the customer, BVN 22123456789, phone 08031234567.");
  assert.equal(r.status, 200);
  const sent = JSON.stringify(foreign.received.at(-1).body);
  assert.ok(!sent.includes("22123456789") && !sent.includes("08031234567") && sent.includes("[BVN hidden]"), "the redacting agent sends a copy with identifiers hidden");
  assert.equal(r.data.obeyme.redacted, true);

  // masking: the organisation's sensitive names and identifiers go out as placeholders and come back as the real values
  assert.equal((await owner.call("/api/settings", "PUT", { sensitiveWords: [{ term: "Ade Stores", tag: "customer" }, { term: "ade stores", tag: "customer" }, { term: "x", tag: "y" }] })).status, 200);
  assert.deepEqual((await owner.call("/api/settings")).data.sensitiveWords, [{ term: "Ade Stores", tag: "customer" }], "duplicates and one-letter names are dropped");
  const masker = (await owner.call("/api/agents", "POST", { name: "Letter Writer", ownerId: me.id, department: "Credit", purpose: "Tests", level: 1, sensitive: "mask" })).data;
  assert.equal(masker.agent.sensitive, "mask");
  const M = agentClient(om.base, masker.key);
  r = await ask(M, "foreign-only", "Remind Ade Stores, acct 0123456789.");
  assert.equal(r.status, 200);
  const out = JSON.stringify(foreign.received.at(-1).body);
  assert.ok(!out.includes("Ade Stores") && !out.includes("0123456789") && out.includes("[CUSTOMER_1]") && out.includes("[ACCOUNT_1]"), "the AI abroad sees placeholders only");
  assert.equal(r.data.choices[0].message.content, "Foreign answered: Remind Ade Stores, acct 0123456789.", "the real details are put back in the answer");
  assert.equal(r.data.obeyme.masked, true);
  const mr = (await owner.call(`/api/receipts/${r.data.obeyme.receipt}`)).data.receipt.body;
  assert.match(mr.reason, /placeholders/);
  assert.ok(!JSON.stringify(mr).includes("Ade Stores"), "the receipt does not keep the real name");
  const ms = await fetch(om.base + "/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${masker.key}`, "content-type": "application/json" }, body: JSON.stringify({ model: "foreign-only", stream: true, messages: [{ role: "user", content: "Remind Ade Stores." }] }) });
  assert.match(await ms.text(), /Foreign answered: Remind Ade Stores\./, "a streamed masked answer arrives restored");
  assert.equal(ms.headers.get("x-obeyme-masked"), "true");
  assert.equal((await ask(A, "foreign-only", "A reminder for ade stores")).status, 403, "a listed name makes a request sensitive for agents that keep it in Nigeria");
  const sdb = new DatabaseSync(join(om.dataDir, "obeyme.db"));
  assert.ok(!JSON.stringify(sdb.prepare("SELECT * FROM settings").all()).includes("Ade Stores"), "the list is sealed");
  sdb.close();

  // pictures and files cannot be checked, so they count as Level 3 and never go abroad
  const pic = [{ role: "user", content: [{ type: "text", text: "Read this statement" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }] }];
  const before3 = foreign.received.length;
  r = await A("/v1/chat/completions", "POST", { model: "foreign-only", messages: pic });
  assert.equal(r.status, 403);
  assert.match(r.data.error.message, /picture or file/);
  assert.equal(foreign.received.length, before3, "a picture is not sent abroad");
  r = await A("/v1/chat/completions", "POST", { model: "assistant", messages: pic });
  assert.match(r.data.choices[0].message.content, /^Local answered/, "a picture may go to the local model");
  r = await H("/v1/chat/completions", "POST", { model: "foreign-only", messages: pic });
  assert.equal(r.status, 200);
  const sentPic = JSON.stringify(foreign.received.at(-1).body);
  assert.ok(!sentPic.includes("base64") && sentPic.includes("[picture or file removed]"), "the hiding agent removes the picture before sending abroad");

  // Ask AI: a signed-in person asks through an agent they are responsible for, with the same rules and a receipt naming them
  r = await owner.call("/api/ask", "POST", { agentId: loan.agent.id, model: "foreign-only", messages: [{ role: "user", content: "What is a savings account?" }] });
  assert.equal(r.status, 200);
  assert.match(r.data.choices[0].message.content, /^Foreign answered/);
  const askReceipt = (await owner.call(`/api/receipts/${r.data.obeyme.receipt}`)).data.receipt.body;
  assert.equal(askReceipt.authority[0], "Amaka Obi");
  r = await owner.call("/api/ask", "POST", { agentId: loan.agent.id, model: "foreign-only", messages: [{ role: "user", content: "BVN 22123456789 please" }] });
  assert.equal(r.status, 403);
  assert.equal(r.data.error.code, "no_allowed_route");
  // a picture in Ask AI is checked the same way: not abroad, but the local model may see it
  const picMsg = [{ role: "user", content: [{ type: "text", text: "What is in this?" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }] }];
  assert.equal((await owner.call("/api/ask", "POST", { agentId: loan.agent.id, model: "foreign-only", messages: picMsg })).status, 403);
  assert.match((await owner.call("/api/ask", "POST", { agentId: loan.agent.id, model: "assistant", messages: picMsg })).data.choices[0].message.content, /^Local answered/);
  // a picture of the wrong kind is not passed on as a picture
  r = await owner.call("/api/ask", "POST", { agentId: loan.agent.id, model: "foreign-only", messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://evil.example/x.png" } }, { type: "text", text: "hi" }] }] });
  assert.equal(r.status, 200, "an outside address is treated as text, not fetched");
  // streamed answers in Ask AI, with the receipt in the first header
  const st = await fetch(om.base + "/api/ask", { method: "POST", headers: { "content-type": "application/json", cookie: owner.cookie(), origin: om.base }, body: JSON.stringify({ agentId: loan.agent.id, model: "foreign-only", stream: true, messages: [{ role: "user", content: "Hello" }] }) });
  assert.match(String(st.headers.get("content-type")), /event-stream/);
  assert.match(await st.text(), /"Foreign "[\s\S]*"streams "/);
  assert.ok(String(st.headers.get("x-obeyme-receipt")).startsWith("rcp_"));
  // an organisation may choose to treat what cannot be read at the agent's own level; that is recorded and flagged
  await owner.call("/api/settings", "PUT", { unreadable: "agent" });
  r = await owner.call("/api/ask", "POST", { agentId: loan.agent.id, model: "foreign-only", messages: picMsg });
  assert.equal(r.status, 200, "at the agent's level, a Level 1 agent may send a picture abroad");
  assert.ok((await owner.call("/api/readiness")).data.findings.some((f: any) => f.id === "unreadable"));
  await owner.call("/api/settings", "PUT", { unreadable: "level3" });
  assert.equal((await owner.call("/api/settings", "PUT", { unreadable: "anything" })).status, 400);

  // fail closed: the only allowed provider is down, so the request fails instead of going abroad
  local.mode = "down";
  const before2 = foreign.received.length;
  r = await ask(S, "assistant", "Records summary");
  assert.equal(r.status, 503);
  assert.equal(r.data.error.code, "allowed_route_unavailable");
  assert.equal(foreign.received.length, before2);
  local.mode = "ok";
  assert.equal((await ask(S, "assistant", "Records summary")).status, 200);

  // streaming: passed through as it arrives, with the receipt id in the first header and the receipt written at the end
  const sr = await fetch(om.base + "/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${loan.key}`, "content-type": "application/json" }, body: JSON.stringify({ model: "assistant", stream: true, messages: [{ role: "user", content: "Stream please" }] }) });
  assert.equal(sr.status, 200);
  assert.match(String(sr.headers.get("content-type")), /event-stream/);
  const streamed = await sr.text();
  assert.match(streamed, /Foreign /);
  assert.match(streamed, /data: \[DONE\]/);
  const sid = sr.headers.get("x-obeyme-receipt")!;
  const sReceipt = (await owner.call(`/api/receipts/${sid}`)).data.receipt.body;
  assert.equal(sReceipt.detail.streamed, true);
  assert.equal(sReceipt.usage.total, 8);
  assert.equal(foreign.received.at(-1).body.stream, true);
  const blockedStream = await A("/v1/chat/completions", "POST", { model: "foreign-only", stream: true, messages: [{ role: "user", content: "BVN 22123456789" }] });
  assert.equal(blockedStream.data.error.code, "no_allowed_route", "streaming follows the same rules");

  // embeddings: the same rules
  r = await A("/v1/embeddings", "POST", { model: "assistant", input: ["policy one", "policy two"] });
  assert.equal(r.status, 200);
  assert.equal(r.data.data.length, 2);
  assert.equal(foreign.received.at(-1).path, "/v1/embeddings");
  r = await A("/v1/embeddings", "POST", { model: "assistant", input: "Customer NIN 12345678901" });
  assert.equal(r.status, 200);
  assert.equal(local.received.at(-1).path, "/v1/embeddings", "sensitive text is embedded by the local model");
  assert.equal((await H("/v1/embeddings", "POST", { model: "foreign-only", input: "NIN 12345678901" })).status, 200);
  assert.ok(!JSON.stringify(foreign.received.at(-1).body).includes("12345678901"), "hidden before going abroad");
  assert.equal((await A("/v1/embeddings", "POST", { model: "assistant", input: { not: "text" } })).data.error.code, "input_required");

  // ---- tools and maker-checker approvals ----
  const pay = (await owner.call("/api/tools", "POST", { name: "payments.transfer", description: "Bank transfer", url: tools.url, money: true })).data;
  const mail = (await owner.call("/api/tools", "POST", { name: "send_email", url: tools.url })).data;
  assert.match(pay.secret, /^omt_/);
  await owner.call(`/api/agents/${loan.agent.id}/grants`, "PUT", { toolId: pay.tool.id, mode: "allow", autoLimit: 500000, oneLimit: 5000000 });
  await owner.call(`/api/agents/${loan.agent.id}/grants`, "PUT", { toolId: mail.tool.id, mode: "approve" });
  assert.equal((await owner.call(`/api/agents/${loan.agent.id}/grants`, "PUT", { toolId: pay.tool.id, mode: "allow", autoLimit: 9, oneLimit: 1 })).status, 400);

  const act = (c: typeof A, tool: string, amount?: number, headers: Record<string, string> = {}) => c("/v1/actions", "POST", { tool, amount, input: { to: "0123456789", note: "test" } }, headers);
  r = await act(A, "payments.transfer", 100000);
  assert.equal(r.status, 200);
  assert.equal(r.data.status, "executed");
  const call1 = tools.calls.at(-1)!;
  const [ts, sig] = [call1.headers["x-obeyme-timestamp"], String(call1.headers["x-obeyme-signature"]).replace("sha256=", "")];
  assert.equal(sig, createHmac("sha256", pay.secret).update(`${ts}.${call1.raw}`).digest("hex"), "the tool can check the call came from ObeyMe");
  assert.equal(call1.body.agent.name, "Loan Assistant");

  // the practice payment tool: same approvals, never calls anything outside, never moves money
  const callsPractice = tools.calls.length;
  const practice = (await owner.call("/api/tools/practice", "POST", {})).data.tool;
  assert.equal(practice.name, "practice.transfer");
  assert.equal((await owner.call("/api/tools/practice", "POST", {})).data.tool.id, practice.id, "added once");
  await owner.call(`/api/agents/${loan.agent.id}/grants`, "PUT", { toolId: practice.id, mode: "allow", autoLimit: 50000, oneLimit: 1000000 });
  r = await act(A, "practice.transfer", 25000);
  assert.equal(r.data.status, "executed");
  r = await act(A, "practice.transfer", 200000);
  assert.equal((r.status), 202);
  assert.equal(r.data.needed, 1);
  r = await act(A, "practice.transfer", 3000000);
  assert.equal(r.data.needed, 2);
  assert.equal(tools.calls.length, callsPractice, "the practice tool calls nothing outside ObeyMe");

  assert.equal((await act(A, "payments.transfer")).status, 403, "money needs an amount");
  assert.equal((await act(D, "payments.transfer", 10)).status, 403, "no grant, no action");

  const callsBefore = tools.calls.length;
  r = await act(A, "payments.transfer", 2000000);
  assert.equal(r.status, 202);
  assert.equal(r.data.needed, 1);
  const pendingOne = r.data.id;
  assert.equal((await owner.call(`/api/actions/${pendingOne}/approve`, "POST", {})).data.code, "maker_checker", "the person responsible for the agent cannot approve it");

  // two more people, invited as approver and admin, each with two-step login
  const invite = async (email: string, name: string, role: string) => {
    const inv = (await owner.call("/api/members/invite", "POST", { email, name, role })).data;
    const c = client(om.base);
    const token = (inv.link as string).split("invite=")[1];
    assert.match(inv.code, /^\d{6}$/);
    assert.equal((await c.call("/api/invite/accept", "POST", { token, email, code: inv.code === "000000" ? "111111" : "000000", password: `${name}-Long-Password-1` })).data.code, "bad_invite_code", "the code is needed as well as the link");
    assert.equal((await c.call("/api/invite/accept", "POST", { token, email: "someone@else.ng", code: inv.code, password: `${name}-Long-Password-1` })).data.code, "bad_invite_code", "and the invited email");
    assert.equal((await c.call("/api/invite/accept", "POST", { token, email, code: ` ${inv.code} `, password: `${name}-Long-Password-1` })).status, 200);
    await c.twoStep();
    return c;
  };
  const bisi = await invite("bisi@kolabank.ng", "Bisi", "approver");
  const chidi = await invite("chidi@kolabank.ng", "Chidi", "admin");
  const viewer = await invite("view@kolabank.ng", "Viewer", "viewer");
  assert.equal((await viewer.call(`/api/actions/${pendingOne}/approve`, "POST", {})).status, 403);
  assert.equal(tools.calls.length, callsBefore, "nothing ran while waiting");
  r = await bisi.call(`/api/actions/${pendingOne}/approve`, "POST", {});
  assert.equal(r.data.action.status, "executed");
  assert.deepEqual(tools.calls.at(-1)!.body.approvedBy, ["Bisi"]);

  r = await act(A, "payments.transfer", 8000000);
  assert.equal(r.data.needed, 2);
  const big = r.data.id;
  assert.equal((await bisi.call(`/api/actions/${big}/approve`, "POST", {})).data.action.status, "pending");
  assert.equal((await bisi.call(`/api/actions/${big}/approve`, "POST", {})).data.code, "already_approved", "two different people");
  assert.equal((await chidi.call(`/api/actions/${big}/approve`, "POST", {})).data.action.status, "executed");
  const agentView = (await A(`/v1/actions/${big}`)).data;
  assert.equal(agentView.status, "executed");
  assert.equal(agentView.result.done, true);

  r = await act(A, "send_email");
  assert.equal(r.status, 202);
  assert.equal((await chidi.call(`/api/actions/${r.data.id}/reject`, "POST", { note: "Wrong customer" })).data.action.status, "rejected");

  // ---- delegation: narrower authority, for a while, and it follows the delegator ----
  assert.equal((await A("/v1/delegations", "POST", { to: "Payments Helper", purpose: "Pay suppliers", minutes: 30, tools: [{ tool: "payments.transfer", mode: "allow", autoLimit: 900000, oneLimit: 1000000 }] })).data.error.code, "exceeds_authority");
  const dg = (await A("/v1/delegations", "POST", { to: "Payments Helper", purpose: "Pay suppliers", minutes: 30, tools: [{ tool: "payments.transfer", mode: "allow", autoLimit: 100000, oneLimit: 1000000 }] })).data;
  assert.match(dg.id, /^dlg_/);
  const viaD = { "x-obeyme-delegation": dg.id };
  assert.equal((await act(D, "payments.transfer", 50000, viaD)).data.status, "executed");
  assert.equal((await act(D, "payments.transfer", 200000, viaD)).data.needed, 1, "above the delegated limit needs approval");
  assert.equal((await act(D, "payments.transfer", 3000000, viaD)).data.needed, 2);
  assert.equal((await act(S, "payments.transfer", 10, viaD)).status, 403, "a delegation works only for the agent it was given to");
  assert.equal((await D("/v1/delegations", "POST", { to: "Records Agent", purpose: "pass it on", minutes: 5, tools: [{ tool: "payments.transfer", mode: "approve2" }] }, viaD)).status, 201, "it can pass on less");

  // ---- pause, resume, revoke ----
  await owner.call(`/api/agents/${loan.agent.id}/pause`, "POST", {});
  assert.equal((await ask(A, "assistant", "hi")).data.error.code, "agent_paused");
  assert.equal((await act(D, "payments.transfer", 50000, viaD)).status, 403, "when the delegator is paused, its delegation stops working");
  await owner.call(`/api/agents/${loan.agent.id}/resume`, "POST", {});
  assert.equal((await act(D, "payments.transfer", 50000, viaD)).data.status, "executed");
  const waiting = (await act(A, "send_email")).data.id;
  assert.equal((await owner.call(`/api/agents/${loan.agent.id}/revoke`, "POST", {})).status, 200);
  assert.equal((await ask(A, "assistant", "hi")).status, 401, "a revoked key stops at once");
  assert.equal((await act(D, "payments.transfer", 50000, viaD)).status, 403, "its delegations end");
  assert.equal((await owner.call(`/api/actions/${waiting}`)).data.action.status, "rejected", "its waiting actions are cancelled");
  assert.equal((await owner.call(`/api/agents/${loan.agent.id}/resume`, "POST", {})).status, 409, "revoked is permanent");

  // ---- the kill switch ----
  await owner.call(`/api/agents/${helper.agent.id}/grants`, "PUT", { toolId: mail.tool.id, mode: "approve" });
  const queued = (await act(D, "send_email")).data.id;
  assert.equal((await owner.call("/api/kill", "POST", { on: true })).data.code, "reason_needed");
  await owner.call("/api/kill", "POST", { on: true, reason: "Suspected prompt injection" });
  assert.equal((await ask(H, "assistant", "hi")).status, 423);
  assert.equal((await bisi.call(`/api/actions/${queued}/approve`, "POST", {})).data.action.status, "rejected", "approved during the kill switch, but not run");
  await owner.call("/api/kill", "POST", { on: false });
  assert.equal((await ask(H, "assistant", "hi")).status, 200);

  // ---- receipts: the record an auditor can check ----
  assert.equal((await viewer.call("/api/receipts/verify")).status, 403, "auditing needs the auditor role");
  const v = (await owner.call("/api/receipts/verify")).data;
  assert.equal(v.ok, true);
  assert.ok(v.count > 40, String(v.count));
  const decisions = (await owner.call("/api/receipts?limit=500")).data.receipts.map((x: any) => x.body.decision);
  for (const d of ["ALLOW", "DENY", "RESTRICT", "REQUIRE_APPROVAL", "RECORD"]) assert.ok(decisions.includes(d), d);
  const refused = (await owner.call("/api/receipts?decision=DENY&limit=500")).data.receipts.find((x: any) => x.body.policy === "data-level-routing");
  assert.deepEqual(refused.body.sensitive, [{ type: "bvn", count: 1 }]);
  assert.ok(!JSON.stringify((await owner.call("/api/receipts?limit=500")).data).includes("22123456789"), "receipts never contain the identifiers themselves");
  const plain = createHash("sha256").update("Check the customer with BVN 22123456789 and account number 0123456789.").digest("hex");
  assert.ok(!JSON.stringify((await owner.call("/api/receipts?limit=500")).data).includes(plain), "fingerprints are keyed, so nobody can recover a BVN by trying them all");

  const exp = await fetch(om.base + "/api/receipts/export", { headers: { cookie: (await owner.call("/api/me")).headers.get("set-cookie") ?? "" } });
  assert.equal(exp.status, 401, "export needs a session");
  const file = join(om.dataDir, "export.json");
  const expBody = (await owner.call("/api/receipts/export")).data;
  writeFileSync(file, JSON.stringify(expBody));
  const keyFile = join(om.dataDir, "key.pem");
  writeFileSync(keyFile, (await (await fetch(om.base + "/.well-known/obeyme-receipt-key")).json()).publicKey);
  assert.match(execFileSync(process.execPath, [join(ROOT, "scripts/verify-receipts.mjs"), file, keyFile], { encoding: "utf8" }), /^OK: \d+ receipts checked/);
  // On Node.js 24+, receipts also carry a post-quantum (ML-DSA-65) signature, and dropping or faking one is caught.
  const { PQ_AVAILABLE } = await import("../src/hybrid.ts");
  if (PQ_AVAILABLE) {
    assert.ok(expBody.pqPublicKey && expBody.receipts.every((r: any) => r.pq_signature), "every receipt is signed post-quantum");
    assert.equal((await (await fetch(om.base + "/.well-known/obeyme-receipt-key")).json()).postQuantum.algorithm, "ML-DSA-65");
    assert.match(execFileSync(process.execPath, [join(ROOT, "scripts/verify-receipts.mjs"), file, keyFile], { encoding: "utf8" }), /post-quantum \(ML-DSA-65\) signature/);
    const noPq = JSON.parse(readFileSync(file, "utf8"));
    noPq.receipts[5].pq_signature = null;
    writeFileSync(file, JSON.stringify(noPq));
    assert.throws(() => execFileSync(process.execPath, [join(ROOT, "scripts/verify-receipts.mjs"), file, keyFile], { stdio: "pipe" }), /missing its post-quantum signature/);
    noPq.receipts[5].pq_signature = expBody.receipts[6].pq_signature;
    writeFileSync(file, JSON.stringify(noPq));
    assert.throws(() => execFileSync(process.execPath, [join(ROOT, "scripts/verify-receipts.mjs"), file, keyFile], { stdio: "pipe" }), /post-quantum signature that does not match/);
    writeFileSync(file, JSON.stringify(expBody));
  }
  const tampered = JSON.parse(readFileSync(file, "utf8"));
  tampered.receipts[3].body.reason = "Nothing happened here.";
  writeFileSync(file, JSON.stringify(tampered));
  assert.throws(() => execFileSync(process.execPath, [join(ROOT, "scripts/verify-receipts.mjs"), file, keyFile], { stdio: "pipe" }), /changed after it was written/);
  assert.throws(() => db.prepare("UPDATE receipts SET decision = 'ALLOW' WHERE seq = 1").run(), /append-only/);
  assert.throws(() => db.prepare("DELETE FROM receipts WHERE seq = 1").run(), /append-only/);

  // ---- keeping hidden copies of prompts, and settings ----
  await owner.call("/api/settings", "PUT", { logging: "redacted" });
  r = await ask(H, "assistant", "Customer NIN 12345678901 asked about fees.");
  const stored = (await owner.call(`/api/receipts/${r.receipt}`)).data.stored;
  assert.ok(stored.prompt.includes("[NIN hidden]") && !stored.prompt.includes("12345678901"));
  assert.equal((await viewer.call(`/api/receipts/${r.receipt}`)).data.stored, null, "only auditors see stored prompts");
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM prompts").all()).includes("fees"), "stored prompts are sealed");

  // ---- members: roles are enforced ----
  assert.equal((await viewer.call("/api/agents", "POST", { name: "Sneaky", ownerId: me.id, level: 1 })).status, 403);
  assert.equal((await bisi.call("/api/providers", "POST", { name: "X", baseUrl: local.url, location: "on_premises", maxLevel: 4 })).status, 403);
  assert.equal((await chidi.call(`/api/members/${me.id}`, "PATCH", { role: "viewer" })).data.code, "forbidden", "an admin cannot demote an owner");
  db.close();
});

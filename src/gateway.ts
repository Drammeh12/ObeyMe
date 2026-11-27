/**
 * The unified AI API (OpenAI-compatible), used by agents and applications with
 * their own key: Authorization: Bearer om_agent_...
 *
 *   GET  /v1/models                 models this agent may use, and where each runs
 *   POST /v1/chat/completions       ask a model; routed by data level, never to a place it may not go
 *   POST /v1/actions                ask to use a tool; allowed, held for approval, or refused
 *   GET  /v1/actions/:id            the outcome of an action
 *   POST /v1/delegations            pass narrower authority to another agent, for a limited time
 *   DELETE /v1/delegations/:id      take it back
 *   GET  /v1/receipts/:id           a receipt about this agent
 *
 * Every answer carries X-ObeyMe-Receipt: the id of its Sovereignty Receipt.
 * Streaming is not supported yet; such requests are refused with a clear error.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { db, setting } from "./db.ts";
import { fingerprint, seal } from "./crypto.ts";
import { HttpError, json, readJson, clientIp, limiter, readCapped } from "./http.ts";
import { agentByKey, models, providers, providerKey, providerHealth, LOCATION_TEXT, type Agent } from "./registry.ts";
import { scan, levelOf, redact, summarise, LABEL } from "./detect.ts";
import { plan, allowedModel } from "./policy.ts";
import { issue, get as getReceipt } from "./receipts.ts";
import { request as requestAction, action, createDelegation, revokeDelegation, killed } from "./actions.ts";
import * as shield from "./shield.ts";

const perAgent = limiter(Number(process.env.OBEYME_AGENT_RPM) || 120, 60_000);
// Wrong keys from one address: after 30 in 10 minutes, that address is refused for a while.
const strikes = new Map<string, number[]>();
const recentStrikes = (ip: string) => (strikes.get(ip) ?? []).filter((t) => t > Date.now() - 10 * 60_000);
function strike(ip: string) { const s = recentStrikes(ip); s.push(Date.now()); strikes.set(ip, s); if (strikes.size > 20_000) strikes.clear(); }
const today = () => new Date().toISOString().slice(0, 10);

function fail(res: ServerResponse, status: number, message: string, code: string, extra: Record<string, unknown> = {}, receipt?: string) {
  json(res, status, { error: { message, type: status >= 500 ? "server_error" : "invalid_request_error", code, ...extra } }, receipt ? { "X-ObeyMe-Receipt": receipt } : {});
}

function authenticate(req: IncomingMessage, res: ServerResponse): Agent | null {
  const ip = clientIp(req);
  if (recentStrikes(ip).length >= 30) { fail(res, 429, "Too many wrong keys from this address. Wait 10 minutes.", "rate_limited"); return null; }
  const key = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "").trim();
  const a = agentByKey(key);
  if (!a) { strike(ip); shield.keyRefused(ip); fail(res, 401, "Unknown or revoked agent key.", "invalid_api_key"); return null; }
  if (a.status === "paused") { fail(res, 403, `${a.name} is paused. Ask ${a.ownerName} or an administrator to resume it.`, "agent_paused"); return null; }
  const k = killed();
  if (k.on) { fail(res, 423, "AI activity is stopped for this organisation (kill switch). Nothing was sent anywhere.", "kill_switch"); return null; }
  if (!perAgent(a.id)) { fail(res, 429, "This agent is sending too many requests. Slow down.", "rate_limited"); return null; }
  const day = today();
  const used = (db.prepare("SELECT requests FROM usage WHERE agent_id = ? AND day = ?").get(a.id, day) as any)?.requests ?? 0;
  if (used >= a.dailyLimit) { fail(res, 429, `${a.name} has reached its limit of ${a.dailyLimit} requests today.`, "daily_limit"); return null; }
  db.prepare("INSERT INTO usage (agent_id, day, requests) VALUES (?, ?, 1) ON CONFLICT(agent_id, day) DO UPDATE SET requests = requests + 1").run(a.id, day);
  db.prepare("UPDATE agents SET last_used_at = ? WHERE id = ?").run(new Date().toISOString(), a.id);
  return a;
}

/** Text of a chat message, whether a string or a list of parts. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p: any) => (p && p.type === "text" ? String(p.text ?? "") : "")).join("\n");
  return "";
}
function redactMessages(messages: any[]): any[] {
  return messages.map((m) => {
    if (typeof m.content === "string") return { ...m, content: redact(m.content) };
    if (Array.isArray(m.content)) return { ...m, content: m.content.map((p: any) => (p && p.type === "text" ? { ...p, text: redact(String(p.text ?? "")) } : p)) };
    return m;
  });
}

const PASS = ["temperature", "top_p", "max_tokens", "max_completion_tokens", "stop", "presence_penalty", "frequency_penalty", "response_format", "seed", "n", "tools", "tool_choice", "user"];

async function chat(req: IncomingMessage, res: ServerResponse, a: Agent): Promise<void> {
  const body = await readJson(req, 2 * 1024 * 1024);
  const alias = String(body.model ?? "").slice(0, 60);
  if (!alias) return fail(res, 400, "Say which model to use (GET /v1/models lists them).", "model_required");
  if (body.stream) return fail(res, 400, "Streaming is not supported yet. Send the request without stream: true.", "stream_unsupported");
  const messages = Array.isArray(body.messages) ? body.messages.slice(0, 500) : null;
  if (!messages || !messages.length) return fail(res, 400, "messages must be a list of chat messages.", "messages_required");
  const agentRef = { id: a.id, name: a.name, owner: a.ownerName, department: a.department };
  if (!allowedModel(a, alias)) {
    const r = issue({ kind: "ai.request", decision: "DENY", reason: `${a.name} may not use ${alias}.`, policy: "model-allowlist", agent: agentRef, authority: [a.ownerName, a.name], level: { declared: a.level } });
    shield.denied(clientIp(req), "/v1/chat/completions");
    return fail(res, 403, `${a.name} is not allowed to use ${alias}.`, "model_not_allowed", {}, r.id);
  }
  const text = messages.map((m: any) => textOf(m?.content)).join("\n");
  const hits = scan(text);
  const detected = levelOf(hits);
  const sensitive = summarise(hits);
  const p = plan(a, alias, detected, models(), providers());
  const logging = setting<"none" | "hash" | "redacted">("logging", "hash");
  const promptHash = logging === "none" ? null : fingerprint(text);
  if (!p.attempts.length) {
    const known = models().some((m) => m.alias === alias);
    const why = !known ? `There is no model called ${alias}.` : sensitive.length && a.sensitive === "block"
      ? `The request contains ${sensitive.map((s) => LABEL[s.type]).join(", ")}, which makes it Level ${p.level}, and no allowed provider for ${alias} may receive Level ${p.level} data. Nothing was sent.`
      : `No provider for ${alias} may receive Level ${p.level} data. Nothing was sent.`;
    const r = issue({ kind: "ai.request", decision: "DENY", reason: why, policy: known ? "data-level-routing" : "model-registry", agent: agentRef, authority: [a.ownerName, a.name], level: { declared: a.level, detected, effective: p.level }, sensitive, promptHash, detail: { refused: p.refused } });
    shield.denied(clientIp(req), "/v1/chat/completions");
    return fail(res, known ? 403 : 404, why, known ? "no_allowed_route" : "model_not_found", { level: p.level }, r.id);
  }
  const extra: Record<string, unknown> = {};
  for (const k of PASS) if (body[k] !== undefined) extra[k] = body[k];
  const tried: { provider: string; error: string }[] = [];
  for (const at of p.attempts) {
    const sendMessages = at.redact ? redactMessages(messages) : messages;
    const key = providerKey(at.provider.id);
    let r: Response;
    try {
      r = await fetch(`${at.provider.baseUrl}/chat/completions`, {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(Number(process.env.OBEYME_UPSTREAM_TIMEOUT_MS) || 60_000),
        headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({ ...extra, model: at.model.upstream, messages: sendMessages, stream: false }),
      });
    } catch (e) {
      providerHealth(at.provider.id, false, (e as Error).message);
      tried.push({ provider: at.provider.name, error: "could not be reached" });
      continue;
    }
    let raw: string;
    try { raw = await readCapped(r, 8 * 1024 * 1024); } catch {
      providerHealth(at.provider.id, false, "answer too large");
      tried.push({ provider: at.provider.name, error: "answer too large" });
      continue;
    }
    let data: any = null;
    try { data = JSON.parse(raw); } catch { /* not JSON */ }
    if (r.status >= 500 || r.status === 429 || !data) {
      providerHealth(at.provider.id, false, `answered ${r.status}`);
      tried.push({ provider: at.provider.name, error: `answered ${r.status}` });
      continue;
    }
    if (!r.ok) {
      providerHealth(at.provider.id, true);
      const msg = String(data?.error?.message ?? `The provider refused the request (${r.status}).`).slice(0, 500);
      const rc = issue({ kind: "ai.request", decision: "DENY", reason: `${at.provider.name} refused the request: ${msg}`, policy: "provider", agent: agentRef, authority: [a.ownerName, a.name], level: { declared: a.level, detected, effective: at.level }, route: { provider: at.provider.name, location: LOCATION_TEXT[at.provider.location], model: at.model.upstream }, sensitive, redacted: at.redact, promptHash });
      return fail(res, r.status, msg, "provider_refused", {}, rc.id);
    }
    providerHealth(at.provider.id, true);
    const answer = (data.choices ?? []).map((c: any) => textOf(c?.message?.content)).join("\n");
    const usage = data.usage ? { prompt: data.usage.prompt_tokens, completion: data.usage.completion_tokens, total: data.usage.total_tokens } : null;
    if (usage?.total) db.prepare("UPDATE usage SET tokens = tokens + ? WHERE agent_id = ? AND day = ?").run(Number(usage.total) || 0, a.id, today());
    const rc = issue({
      kind: "ai.request", decision: at.redact ? "RESTRICT" : "ALLOW",
      reason: at.redact ? `Sent to ${at.provider.name} with ${sensitive.map((s) => LABEL[s.type]).join(", ")} hidden, because it may only receive Level ${at.provider.maxLevel} data.` : `Level ${at.level} request; ${at.provider.name} may receive up to Level ${at.provider.maxLevel}.`,
      policy: "data-level-routing", agent: agentRef, authority: [a.ownerName, a.name],
      level: { declared: a.level, detected, effective: at.level }, route: { provider: at.provider.name, location: LOCATION_TEXT[at.provider.location], model: at.model.upstream },
      sensitive, redacted: at.redact, promptHash, responseHash: logging === "none" ? null : fingerprint(answer), usage, detail: tried.length ? { fallbackFrom: tried } : undefined,
    });
    if (logging === "redacted") db.prepare("INSERT INTO prompts (receipt_id, sealed) VALUES (?, ?)").run(rc.id, seal(JSON.stringify({ prompt: redact(text).slice(0, 50_000), answer: redact(answer).slice(0, 50_000) }), `prompt:${rc.id}`));
    return json(res, 200, { ...data, model: alias, obeyme: { receipt: rc.id, level: at.level, provider: at.provider.name, location: LOCATION_TEXT[at.provider.location], redacted: at.redact, hidden: at.redact ? sensitive : [] } }, { "X-ObeyMe-Receipt": rc.id });
  }
  const rc = issue({ kind: "ai.request", decision: "DENY", reason: `Every provider allowed to receive this Level ${p.level} request failed. It was not sent anywhere else.`, policy: "fail-closed", agent: agentRef, authority: [a.ownerName, a.name], level: { declared: a.level, detected, effective: p.level }, sensitive, promptHash, detail: { tried, refused: p.refused } });
  shield.error("No allowed AI provider answered", "/v1/chat/completions");
  return fail(res, 503, "No allowed provider is available right now. The request was not sent to any other provider.", "allowed_route_unavailable", { tried }, rc.id);
}

export async function gateway(req: IncomingMessage, res: ServerResponse, path: string, method: string): Promise<boolean> {
  if (!path.startsWith("/v1/")) return false;
  try {
    const a = authenticate(req, res);
    if (!a) return true;
    if (method === "GET" && path === "/v1/models") {
      const ps = new Map(providers().map((p) => [p.id, p]));
      const seen = new Map<string, any>();
      for (const m of models()) {
        const p = ps.get(m.providerId);
        if (!p || !p.enabled || !allowedModel(a, m.alias)) continue;
        const e = seen.get(m.alias) ?? { id: m.alias, object: "model", owned_by: "obeyme", obeyme: { routes: [] as any[] } };
        e.obeyme.routes.push({ provider: p.name, location: LOCATION_TEXT[p.location], maxLevel: p.maxLevel, usableAtYourLevel: p.maxLevel >= a.level });
        seen.set(m.alias, e);
      }
      return json(res, 200, { object: "list", data: [...seen.values()], agent: { name: a.name, level: a.level } }), true;
    }
    if (method === "POST" && path === "/v1/chat/completions") return await chat(req, res, a), true;
    if (method === "POST" && path === "/v1/actions") {
      const out = await requestAction(a, await readJson(req), String(req.headers["x-obeyme-delegation"] ?? "") || null, clientIp(req));
      if (out.decision === "DENY") return fail(res, 403, out.why ?? "Refused.", "action_denied", {}, out.receipt), true;
      return json(res, out.status, { ...out.view, decision: out.decision, why: out.why }, { "X-ObeyMe-Receipt": out.receipt }), true;
    }
    const am = path.match(/^\/v1\/actions\/(act_[0-9a-f]{20})$/);
    if (method === "GET" && am) {
      const v = action(am[1], true);
      if (!v || v.agentId !== a.id) return fail(res, 404, "No such action.", "not_found"), true;
      return json(res, 200, v), true;
    }
    if (method === "POST" && path === "/v1/delegations") {
      const d = createDelegation(a, await readJson(req), String(req.headers["x-obeyme-delegation"] ?? "") || null);
      return json(res, 201, d), true;
    }
    const dm = path.match(/^\/v1\/delegations\/(dlg_[0-9a-f]{20})$/);
    if (method === "DELETE" && dm) {
      const row = db.prepare("SELECT from_agent FROM delegations WHERE id = ?").get(dm[1]) as any;
      if (!row || row.from_agent !== a.id) return fail(res, 404, "No such delegation of yours.", "not_found"), true;
      revokeDelegation(dm[1], a.name);
      return json(res, 200, { ok: true }), true;
    }
    const rm = path.match(/^\/v1\/receipts\/(rcp_[0-9a-f]{20})$/);
    if (method === "GET" && rm) {
      const r = getReceipt(rm[1]);
      if (!r || r.body.agent?.id !== a.id) return fail(res, 404, "No such receipt for this agent.", "not_found"), true;
      return json(res, 200, r), true;
    }
    fail(res, 404, "Unknown endpoint. See /docs for the API.", "not_found");
    return true;
  } catch (e) {
    if (e instanceof HttpError) { fail(res, e.status, e.message, e.code); return true; }
    console.error("gateway:", e);
    shield.error("Gateway error", path);
    fail(res, 500, "Something went wrong inside ObeyMe. Nothing was sent.", "internal");
    return true;
  }
}

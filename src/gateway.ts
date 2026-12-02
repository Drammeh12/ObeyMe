/**
 * The unified AI API (OpenAI-compatible), used by agents and applications with
 * their own key: Authorization: Bearer om_agent_...
 *
 *   GET  /v1/models                 models this agent may use, and where each runs
 *   POST /v1/chat/completions       ask a model (streaming too); routed by data level, never to a place it may not go
 *   POST /v1/embeddings             turn text into vectors, with the same rules
 *   POST /v1/actions                ask to use a tool; allowed, held for approval, or refused
 *   GET  /v1/actions/:id            the outcome of an action
 *   POST /v1/delegations            pass narrower authority to another agent, for a limited time
 *   DELETE /v1/delegations/:id      take it back
 *   GET  /v1/receipts/:id           a receipt about this agent
 *
 * Every answer carries X-ObeyMe-Receipt: the id of its Sovereignty Receipt.
 * A streamed answer gets the id in its first header; the receipt is written when the answer ends.
 */
import { dailyFull } from "./quota.ts";
import { guardUrl } from "./netguard.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { db, setting } from "./db.ts";
import { fingerprint, seal } from "./crypto.ts";
import { HttpError, json, readJson, clientIp, limiter, readCapped } from "./http.ts";
import { agentByKey, models, providers, providerKey, providerHealth, LOCATION_TEXT, type Agent } from "./registry.ts";
import { scan, levelOf, redact, summarise, LABEL } from "./detect.ts";
import { plan, allowedModel } from "./policy.ts";
import { issue, reserveId, get as getReceipt } from "./receipts.ts";
import * as install from "./location.ts";
import { request as requestAction, action, createDelegation, revokeDelegation, killed } from "./actions.ts";
import * as licence from "./licence.ts";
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
  return admit(a, res);
}

/** The checks every request from a known agent passes, whether it came with the agent's key or from a person using the agent in Ask AI. */
function admit(a: Agent, res: ServerResponse): Agent | null {
  if (a.status === "revoked") { fail(res, 403, `${a.name} has been revoked.`, "agent_revoked"); return null; }
  if (a.status === "paused") { fail(res, 403, `${a.name} is paused. Ask ${a.ownerName} or an administrator to resume it.`, "agent_paused"); return null; }
  const k = killed();
  if (k.on) { fail(res, 423, "AI activity is stopped for this organisation (kill switch). Nothing was sent anywhere.", "kill_switch"); return null; }
  if (licence.suspended().on) { fail(res, 423, "This organisation's ObeyMe licence is suspended. Contact Bash Lucent. Nothing was sent anywhere.", "licence_suspended"); return null; }
  if (!perAgent(a.id)) { fail(res, 429, "This agent is sending too many requests. Slow down.", "rate_limited"); return null; }
  const day = today();
  const used = (db.prepare("SELECT requests FROM usage WHERE agent_id = ? AND day = ?").get(a.id, day) as any)?.requests ?? 0;
  if (used >= a.dailyLimit) { fail(res, 429, `${a.name} has reached its limit of ${a.dailyLimit} requests today.`, "daily_limit"); return null; }
  if (dailyFull(day)) { fail(res, 429, "This hosted account has used today's requests. It resets at midnight (UTC).", "hosted_limit"); return null; }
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
    if (Array.isArray(m.content)) return { ...m, content: m.content.map((p: any) => (p && p.type === "text" ? { ...p, text: redact(String(p.text ?? "")) } : { type: "text", text: "[picture or file removed]" })) };
    return m;
  });
}

const PASS = ["temperature", "top_p", "max_tokens", "max_completion_tokens", "stop", "presence_penalty", "frequency_penalty", "response_format", "seed", "n", "tools", "tool_choice", "user", "stream_options"];
const EMBED_PASS = ["encoding_format", "dimensions", "user"];
type Kind = "chat" | "embeddings";
const ENDPOINT: Record<Kind, string> = { chat: "/v1/chat/completions", embeddings: "/v1/embeddings" };

function embedText(input: unknown): string | null {
  if (typeof input === "string") return input;
  if (Array.isArray(input) && input.every((x) => typeof x === "string")) return input.join("\n");
  return null;
}
const redactInput = (input: unknown) => (typeof input === "string" ? redact(input) : (input as string[]).map((x) => redact(x)));

/**
 * One path for chat, streamed chat and embeddings: the same checks, routing,
 * fallback and receipt for all of them.
 */
async function routed(req: IncomingMessage, res: ServerResponse, a: Agent, kind: Kind, opts: { body?: any; person?: string } = {}): Promise<void> {
  const body = opts.body ?? await readJson(req, 4 * 1024 * 1024);
  const where = ENDPOINT[kind];
  const alias = String(body.model ?? "").slice(0, 60);
  if (!alias) return fail(res, 400, "Say which model to use (GET /v1/models lists them).", "model_required");
  const stream = kind === "chat" && body.stream === true;
  let text: string;
  if (kind === "chat") {
    if (!Array.isArray(body.messages) || !body.messages.length) return fail(res, 400, "messages must be a list of chat messages.", "messages_required");
    if (body.messages.length > 500) return fail(res, 400, "Too many messages in one request (500 at most).", "too_many_messages");
    text = body.messages.map((m: any) => textOf(m?.content)).join("\n");
  } else {
    const t = embedText(body.input);
    if (t === null) return fail(res, 400, "input must be a string or a list of strings.", "input_required");
    if (Array.isArray(body.input) && body.input.length > 2048) return fail(res, 400, "Too many inputs in one request (2048 at most).", "too_many_inputs");
    text = t;
  }
  const agentRef = { id: a.id, name: a.name, owner: a.ownerName, department: a.department };
  const authority = [opts.person ?? a.ownerName, a.name];
  const kindName = kind === "chat" ? "ai.request" : "ai.embeddings";
  if (!allowedModel(a, alias)) {
    const r = issue({ kind: kindName, decision: "DENY", reason: `${a.name} may not use ${alias}.`, policy: "model-allowlist", agent: agentRef, authority, level: { declared: a.level } });
    shield.denied(clientIp(req), where);
    return fail(res, 403, `${a.name} is not allowed to use ${alias}.`, "model_not_allowed", {}, r.id);
  }
  const hits = scan(text);
  let detected = levelOf(hits);
  const sensitive = summarise(hits);
  // Pictures, files and sound cannot be checked for identifiers, so they count as Level 3:
  // if ObeyMe cannot check it, it does not leave for a place that may not receive Level 3 data.
  const unreadable = kind === "chat" ? unreadableParts(body.messages) : 0;
  if (unreadable) { if (unreadableIsLevel3()) detected = Math.max(detected, 3); sensitive.push({ type: "attachment", count: unreadable }); }
  const logging = setting<"none" | "hash" | "redacted">("logging", "hash");
  const promptHash = logging === "none" ? null : fingerprint(text);
  const p = plan(a, alias, detected, models(), providers());

  // The installation itself must be allowed to carry this level.
  const here = install.refuses(p.level);
  if (here) {
    const r = issue({ kind: kindName, decision: "DENY", reason: here, policy: "installation-location", agent: agentRef, authority, level: { declared: a.level, detected, effective: p.level }, sensitive, promptHash });
    shield.denied(clientIp(req), where);
    return fail(res, 403, here, "installation_not_allowed", { level: p.level }, r.id);
  }
  if (!p.attempts.length) {
    const known = models().some((m) => m.alias === alias);
    const why = !known ? `There is no model called ${alias}.` : sensitive.length && a.sensitive === "block"
      ? `The request contains ${sensitive.map((s) => LABEL[s.type]).join(", ")}, which makes it Level ${p.level}, and no allowed provider for ${alias} may receive Level ${p.level} data. Nothing was sent.`
      : `No provider for ${alias} may receive Level ${p.level} data. Nothing was sent.`;
    const r = issue({ kind: kindName, decision: "DENY", reason: why, policy: known ? "data-level-routing" : "model-registry", agent: agentRef, authority, level: { declared: a.level, detected, effective: p.level }, sensitive, promptHash, detail: { refused: p.refused } });
    shield.denied(clientIp(req), where);
    return fail(res, known ? 403 : 404, why, known ? "no_allowed_route" : "model_not_found", { level: p.level }, r.id);
  }

  const extra: Record<string, unknown> = {};
  for (const k of kind === "chat" ? PASS : EMBED_PASS) if (body[k] !== undefined) extra[k] = body[k];
  const tried: { provider: string; error: string }[] = [];
  const timeoutMs = Number(process.env.OBEYME_UPSTREAM_TIMEOUT_MS) || (stream ? 300_000 : 60_000);
  for (const at of p.attempts) {
    const route = { provider: at.provider.name, location: LOCATION_TEXT[at.provider.location], model: at.model.upstream };
    const upstreamBody = kind === "chat"
      ? { ...extra, model: at.model.upstream, messages: at.redact ? redactMessages(body.messages) : body.messages, stream }
      : { ...extra, model: at.model.upstream, input: at.redact ? redactInput(body.input) : body.input };
    const key = providerKey(at.provider.id);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let r: Response;
    try {
      await guardUrl(at.provider.baseUrl, at.provider.name);
      r = await fetch(`${at.provider.baseUrl}${kind === "chat" ? "/chat/completions" : "/embeddings"}`, {
        method: "POST", redirect: "manual", signal: ctrl.signal,
        headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify(upstreamBody),
      });
    } catch (e) {
      clearTimeout(timer);
      providerHealth(at.provider.id, false, (e as Error).message);
      tried.push({ provider: at.provider.name, error: "could not be reached" });
      continue;
    }
    const base = { kind: kindName, policy: "data-level-routing", agent: agentRef, authority, level: { declared: a.level, detected, effective: at.level }, route, sensitive, redacted: at.redact, promptHash };
    const allowReason = at.redact ? `Sent to ${at.provider.name} with ${sensitive.map((s) => LABEL[s.type]).join(", ")} hidden, because it may only receive Level ${at.provider.maxLevel} data.` : `Level ${at.level} request; ${at.provider.name} may receive up to Level ${at.provider.maxLevel}.`;

    // A streamed answer: passed on as it arrives; the receipt is written when it ends.
    if (stream && r.ok && String(r.headers.get("content-type") ?? "").includes("text/event-stream") && r.body) {
      providerHealth(at.provider.id, true);
      const rid = reserveId();
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff", "X-ObeyMe-Receipt": rid, "X-ObeyMe-Level": String(at.level), "X-ObeyMe-Location": encodeURIComponent(route.location), "X-ObeyMe-Redacted": String(at.redact) });
      res.on("close", () => ctrl.abort());
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "", answer = "", size = 0, usage: any = null, cut = false;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 8 * 1024 * 1024) { cut = true; ctrl.abort(); break; }
          res.write(value);
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line.startsWith("data:")) continue;
            const d = line.slice(5).trim();
            if (d === "[DONE]") continue;
            try { const j = JSON.parse(d); for (const c of j.choices ?? []) answer += textOf(c?.delta?.content ?? ""); if (j.usage) usage = j.usage; } catch { /* not JSON */ }
          }
        }
      } catch { cut = true; }
      clearTimeout(timer);
      const u = usage ? { prompt: usage.prompt_tokens, completion: usage.completion_tokens, total: usage.total_tokens } : null;
      if (u?.total) db.prepare("UPDATE usage SET tokens = tokens + ? WHERE agent_id = ? AND day = ?").run(Number(u.total) || 0, a.id, today());
      issue({ ...base, decision: at.redact ? "RESTRICT" : "ALLOW", reason: allowReason + (cut ? " The answer was cut off." : ""), responseHash: logging === "none" ? null : fingerprint(answer), usage: u, detail: { streamed: true, ...(tried.length ? { fallbackFrom: tried } : {}) } }, rid);
      if (logging === "redacted") db.prepare("INSERT INTO prompts (receipt_id, sealed) VALUES (?, ?)").run(rid, seal(JSON.stringify({ prompt: redact(text).slice(0, 50_000), answer: redact(answer).slice(0, 50_000) }), `prompt:${rid}`));
      if (!res.writableEnded) { res.write(`: obeyme receipt=${rid}\n\n`); res.end(); }
      return;
    }

    let raw: string;
    try { raw = await readCapped(r, 32 * 1024 * 1024); } catch {
      clearTimeout(timer);
      providerHealth(at.provider.id, false, "answer too large");
      tried.push({ provider: at.provider.name, error: "answer too large" });
      continue;
    }
    clearTimeout(timer);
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
      const rc = issue({ ...base, decision: "DENY", reason: `${at.provider.name} refused the request: ${msg}`, policy: "provider" });
      return fail(res, r.status, msg, "provider_refused", {}, rc.id);
    }
    providerHealth(at.provider.id, true);
    const answer = kind === "chat" ? (data.choices ?? []).map((c: any) => textOf(c?.message?.content)).join("\n") : "";
    const usage = data.usage ? { prompt: data.usage.prompt_tokens, completion: data.usage.completion_tokens, total: data.usage.total_tokens } : null;
    if (usage?.total) db.prepare("UPDATE usage SET tokens = tokens + ? WHERE agent_id = ? AND day = ?").run(Number(usage.total) || 0, a.id, today());
    const rc = issue({ ...base, decision: at.redact ? "RESTRICT" : "ALLOW", reason: allowReason, responseHash: logging === "none" || kind !== "chat" ? null : fingerprint(answer), usage, detail: tried.length ? { fallbackFrom: tried } : undefined });
    if (logging === "redacted") db.prepare("INSERT INTO prompts (receipt_id, sealed) VALUES (?, ?)").run(rc.id, seal(JSON.stringify({ prompt: redact(text).slice(0, 50_000), answer: redact(answer).slice(0, 50_000) }), `prompt:${rc.id}`));
    if (stream) {
      // The provider answered without streaming: send the whole answer as one event, as OpenAI clients expect.
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-ObeyMe-Receipt": rc.id });
      const choices = (data.choices ?? []).map((c: any, i: number) => ({ index: i, delta: { role: "assistant", content: textOf(c?.message?.content) }, finish_reason: c?.finish_reason ?? "stop" }));
      res.end(`data: ${JSON.stringify({ id: data.id, object: "chat.completion.chunk", model: alias, choices })}\n\ndata: [DONE]\n\n`);
      return;
    }
    return json(res, 200, { ...data, model: alias, obeyme: { receipt: rc.id, level: at.level, provider: at.provider.name, location: LOCATION_TEXT[at.provider.location], redacted: at.redact, hidden: at.redact ? sensitive : [] } }, { "X-ObeyMe-Receipt": rc.id });
  }
  const rc = issue({ kind: kindName, decision: "DENY", reason: `Every provider allowed to receive this Level ${p.level} request failed. It was not sent anywhere else.`, policy: "fail-closed", agent: agentRef, authority, level: { declared: a.level, detected, effective: p.level }, sensitive, promptHash, detail: { tried, refused: p.refused } });
  shield.error("No allowed AI provider answered", where);
  return fail(res, 503, "No allowed provider is available right now. The request was not sent to any other provider.", "allowed_route_unavailable", { tried }, rc.id);
}

/** The organisation's choice for what ObeyMe cannot read (pictures, files, voice): Level 3 (the default and safest), or the agent's own level. */
export const unreadableIsLevel3 = () => setting<"level3" | "agent">("unreadable", "level3") !== "agent";

/**
 * A voice note from a signed-in person, turned into text by a speech model (the model named "voice").
 * Sound cannot be checked before it is sent, so it follows the same rule as pictures; the text that comes
 * back is checked like any typed message when the person sends it.
 */
export async function transcribeAs(req: IncomingMessage, res: ServerResponse, a: Agent, audio: Buffer, mime: string, person: string): Promise<void> {
  try {
    if (!admit(a, res)) return;
    const agentRef = { id: a.id, name: a.name, owner: a.ownerName, department: a.department };
    const authority = [person, a.name];
    const detected = unreadableIsLevel3() ? 3 : 1;
    const sensitive = [{ type: "attachment" as const, count: 1 }];
    const p = plan(a, "voice", detected, models(), providers());
    const here = install.refuses(p.level);
    if (here) {
      const r = issue({ kind: "ai.transcription", decision: "DENY", reason: here, policy: "installation-location", agent: agentRef, authority, level: { declared: a.level, detected, effective: p.level }, sensitive });
      return fail(res, 403, `${here} A voice note cannot be checked before it is sent, so it counts as Level ${p.level}.`, "installation_not_allowed", { level: p.level }, r.id);
    }
    const attempts = p.attempts.filter((x) => !x.redact); // sound cannot be hidden in part
    if (!attempts.length) {
      const known = models().some((m) => m.alias === "voice");
      const why = !known ? "No speech model yet. An administrator adds a model named voice (for example whisper-large-v3) to use voice notes." : `A voice note cannot be checked before it is sent, so it counts as Level ${p.level}, and no speech provider may receive Level ${p.level} data. Nothing was sent.`;
      const r = issue({ kind: "ai.transcription", decision: "DENY", reason: why, policy: known ? "data-level-routing" : "model-registry", agent: agentRef, authority, level: { declared: a.level, detected, effective: p.level }, sensitive });
      return fail(res, known ? 403 : 404, why, known ? "no_allowed_route" : "no_voice_model", { level: p.level }, r.id);
    }
    const tried: { provider: string; error: string }[] = [];
    for (const at of attempts) {
      const route = { provider: at.provider.name, location: LOCATION_TEXT[at.provider.location], model: at.model.upstream };
      const key = providerKey(at.provider.id);
      const form = new FormData();
      form.append("model", at.model.upstream);
      form.append("file", new Blob([audio], { type: mime || "audio/webm" }), mime.includes("ogg") ? "voice.ogg" : mime.includes("mp4") ? "voice.m4a" : "voice.webm");
      let r: Response;
      try {
        await guardUrl(at.provider.baseUrl, at.provider.name);
        r = await fetch(`${at.provider.baseUrl}/audio/transcriptions`, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(120_000), headers: key ? { authorization: `Bearer ${key}` } : {}, body: form });
      } catch (e) { providerHealth(at.provider.id, false, (e as Error).message); tried.push({ provider: at.provider.name, error: "could not be reached" }); continue; }
      if (!r.ok) { tried.push({ provider: at.provider.name, error: `answered ${r.status}` }); continue; }
      providerHealth(at.provider.id, true);
      let text = "";
      try { const j: any = await r.json(); text = String(j.text ?? ""); } catch { tried.push({ provider: at.provider.name, error: "gave no text" }); continue; }
      const rc = issue({ kind: "ai.transcription", decision: "ALLOW", reason: `Voice note turned into text by ${at.provider.name}; it may receive up to Level ${at.provider.maxLevel}.`, policy: "data-level-routing", agent: agentRef, authority, level: { declared: a.level, detected, effective: at.level }, route, sensitive });
      return json(res, 200, { text, obeyme: { receipt: rc.id, level: at.level, provider: at.provider.name, location: route.location } }, { "X-ObeyMe-Receipt": rc.id });
    }
    const rc = issue({ kind: "ai.transcription", decision: "DENY", reason: "Every allowed speech provider failed. The voice note was not sent anywhere else.", policy: "fail-closed", agent: agentRef, authority, level: { declared: a.level, detected, effective: p.level }, sensitive, detail: { tried } });
    return fail(res, 503, "No allowed speech provider answered. The voice note was not sent anywhere else.", "allowed_route_unavailable", { tried }, rc.id);
  } catch (e) {
    if (e instanceof HttpError) return fail(res, e.status, e.message, e.code);
    console.error("voice:", e);
    fail(res, 500, "Something went wrong inside ObeyMe. Nothing was sent.", "internal");
  }
}

/** Pictures, files and sound inside chat messages. */
function unreadableParts(messages: any[]): number {
  let n = 0;
  for (const m of messages) if (Array.isArray(m?.content)) for (const p of m.content) if (p && p.type !== "text") n++;
  return n;
}

/** A signed-in person asking through one of the organisation's agents (the Ask AI page). Same checks, routing and receipt as the API. */
export async function chatAs(req: IncomingMessage, res: ServerResponse, a: Agent, body: any, person: string): Promise<void> {
  try {
    if (!admit(a, res)) return;
    await routed(req, res, a, "chat", { body: { ...body, stream: body.stream === true }, person });
  } catch (e) {
    if (e instanceof HttpError) return fail(res, e.status, e.message, e.code);
    console.error("ask:", e);
    fail(res, 500, "Something went wrong inside ObeyMe. Nothing was sent.", "internal");
  }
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
    if (method === "POST" && path === "/v1/chat/completions") return await routed(req, res, a, "chat"), true;
    if (method === "POST" && path === "/v1/embeddings") return await routed(req, res, a, "embeddings"), true;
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

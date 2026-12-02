// Shared test helpers: a real ObeyMe server in a child process, stand-in AI
// providers (OpenAI-compatible), a stand-in tool, and signed-in people.
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeFor, stepAt } from "../src/totp.ts";

export const ROOT = join(import.meta.dirname, "..");

export interface Upstream { url: string; server: Server; received: any[]; mode: "ok" | "down" | "error"; close(): Promise<void> }
/** An OpenAI-compatible model server that remembers what it received. */
export async function upstream(name: string): Promise<Upstream> {
  const u: Upstream = { url: "", server: null as any, received: [], mode: "ok", close: () => new Promise((r) => u.server.close(() => r())) };
  u.server = createServer(async (req, res) => {
    if (req.url === "/v1/audio/transcriptions") {
      const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
      if (u.mode === "down") { req.socket.destroy(); return; }
      u.received.push({ body: { multipart: Buffer.concat(chunks).length }, auth: req.headers.authorization, path: req.url });
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ text: `${name} heard a voice note.` })); return;
    }
    let raw = ""; for await (const c of req) raw += c;
    if (u.mode === "down") { req.socket.destroy(); return; }
    if (u.mode === "error") { res.writeHead(500); res.end("{}"); return; }
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: [{ id: `${name}-model` }] })); return; }
    const body = JSON.parse(raw || "{}");
    u.received.push({ body, auth: req.headers.authorization, path: req.url });
    if (req.url === "/v1/embeddings") {
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", model: body.model, data: inputs.map((_: unknown, i: number) => ({ object: "embedding", index: i, embedding: [0.1, 0.2, 0.3] })), usage: { prompt_tokens: 4, total_tokens: 4 } }));
      return;
    }
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const piece of [`${name} `, "streams ", "an answer."]) res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: piece } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } })}\n\n`);
      res.end("data: [DONE]\n\n");
      return;
    }
    const last = body.messages?.[body.messages.length - 1]?.content ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: `${name} answered: ${String(last).slice(0, 60)}` }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
  });
  await new Promise<void>((r) => u.server.listen(0, "127.0.0.1", () => r()));
  u.url = `http://127.0.0.1:${(u.server.address() as any).port}/v1`;
  return u;
}

/** A tool endpoint that records signed calls. */
export async function toolServer() {
  const calls: { headers: any; raw: string; body: any }[] = [];
  const server = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    calls.push({ headers: req.headers, raw, body: JSON.parse(raw) });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ done: true, reference: `REF-${calls.length}` }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return { url: `http://127.0.0.1:${(server.address() as any).port}/hook`, calls, close: () => new Promise<void>((r) => server.close(() => r())) };
}

export async function startObeyMe(extraEnv: Record<string, string> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "obeyme-"));
  const port = 20000 + Math.floor(Math.random() * 30000);
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), OBEYME_DATA_DIR: dataDir, OBEYME_SETUP_CODE: "setup-code-for-tests", OBEYME_ALLOW_HTTP: "1", ...extraEnv };
  const proc: ChildProcess = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", join(ROOT, "src/server.ts")], { env, stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; i < 100; i++) { try { await fetch(base + "/health"); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  return { base, dataDir, proc, stop: () => { proc.kill(); rmSync(dataDir, { recursive: true, force: true }); } };
}

export function client(base: string) {
  // Cookies by name (a hosted ObeyMe sets om_session and om_space together).
  const jar = new Map<string, string>();
  let cookie = "";
  const call = async (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    cookie = [...jar].filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join("; ");
    const raw = await r.text(); let data: any = null; try { data = JSON.parse(raw); } catch { data = raw; }
    return { status: r.status, data, headers: r.headers };
  };
  /** Sets up two-step login for the signed-in person and returns their secret. */
  const twoStep = async () => {
    const s = (await call("/api/2fa/start", "POST", {})).data;
    const r = await call("/api/2fa/confirm", "POST", { code: codeFor(s.secret, stepAt()) });
    if (r.status !== 200) throw new Error(JSON.stringify(r.data));
    return s.secret as string;
  };
  return { call, twoStep, cookie: () => cookie, setCookie: (k: string, v: string) => { jar.set(k, v); cookie = [...jar].filter(([, x]) => x).map(([a, x]) => `${a}=${x}`).join("; "); } };
}

/** An agent calling the unified API with its key. */
export function agentClient(base: string, key: string) {
  return async (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${key}`, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const raw = await r.text(); let data: any = null; try { data = JSON.parse(raw); } catch { data = raw; }
    return { status: r.status, data, receipt: r.headers.get("x-obeyme-receipt") };
  };
}

/** A ready installation: the owner signed in with two-step login, and one provider and model. */
export async function ready(om: { base: string }, providerUrl: string, location = "on_premises", maxLevel = 4) {
  const owner = client(om.base);
  await owner.call("/api/setup", "POST", { code: "setup-code-for-tests", email: "owner@kolabank.ng", name: "Owner One", password: "Owner-Long-Password-1" });
  await owner.twoStep();
  const p = (await owner.call("/api/providers", "POST", { name: "Local", baseUrl: providerUrl, location, maxLevel })).data.provider;
  await owner.call("/api/models", "POST", { alias: "assistant", providerId: p.id, upstream: "m", priority: 1 });
  const me = (await owner.call("/api/me")).data.user;
  return { owner, me };
}

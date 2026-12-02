// Small HTTP helpers: responses with security headers, bodies with size limits,
// cookies, the caller's address and rate limits.
import type { IncomingMessage, ServerResponse } from "node:http";
import { HOSTED, spaceId } from "./db.ts";

// Behind a reverse proxy (always the case on Bash Cloud, so on by default there; TRUST_PROXY=0 turns it off).
export const TRUST_PROXY = process.env.TRUST_PROXY === "1" || (process.env.TRUST_PROXY !== "0" && !!process.env.BASHCLOUD_DISK_PATH);
export const PUBLIC_URL = (process.env.OBEYME_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
export const HTTPS = PUBLIC_URL.startsWith("https://") || TRUST_PROXY;

export const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(self), geolocation=(), payment=()",
  ...(HTTPS ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" } : {}),
};

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code = "error") { super(message); this.status = status; this.code = code; }
}

export function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  if (headers["Set-Cookie"]) headers = { ...headers, "Set-Cookie": withSpaceCookie(headers["Set-Cookie"]) };
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": CSP, ...SECURITY_HEADERS, ...headers });
  res.end(JSON.stringify(body));
}

export async function readText(req: IncomingMessage, limit = 256 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) { (req as any)._tooLarge = true; throw new HttpError(413, "The request is too large.", "too_large"); }
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}
export async function readJson(req: IncomingMessage, limit?: number): Promise<any> {
  const kept = (req as any)._json;
  if (kept !== undefined) return kept;
  const t = await readText(req, limit);
  if (!t) return ((req as any)._json = {});
  try {
    const v = JSON.parse(t);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    (req as any)._json = v;
    return v;
  } catch { throw new HttpError(400, "The body must be a JSON object.", "bad_json"); }
}

export function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/** The caller's address. Behind a trusted proxy, the last address it added. */
export function clientIp(req: IncomingMessage): string {
  if (TRUST_PROXY) {
    const fwd = String(req.headers["x-forwarded-for"] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (fwd.length) return fwd[fwd.length - 1].slice(0, 64);
  }
  return (req.socket.remoteAddress ?? "unknown").slice(0, 64);
}

/** State-changing browser requests must come from this site (on top of SameSite=Strict cookies). */
export function sameSite(req: IncomingMessage): boolean {
  const host = req.headers.host;
  const check = (u?: string) => { if (!u) return undefined; try { return new URL(u).host === host; } catch { return false; } };
  const o = check(req.headers.origin as string | undefined), r = check(req.headers.referer as string | undefined);
  return !(o === false || (o === undefined && r === false));
}

/** Hosted: a session cookie travels with the company it belongs to (om_space). */
export function withSpaceCookie(c: string | string[]): string | string[] {
  if (!HOSTED) return c;
  const list = Array.isArray(c) ? c : [c];
  const s = list.find((x) => x.startsWith("om_session="));
  if (!s) return c;
  const age = Number(/Max-Age=(\d+)/.exec(s)?.[1] ?? 0);
  return [...list, `om_space=${age ? spaceId() : ""}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${HTTPS ? "; Secure" : ""}`];
}
export const sessionCookie = (value: string, maxAge: number) => `om_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${HTTPS ? "; Secure" : ""}`;

export function limiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string): boolean => {
    const since = Date.now() - windowMs;
    const recent = (hits.get(key) ?? []).filter((t) => t > since);
    if (recent.length >= max) { hits.set(key, recent); return false; }
    recent.push(Date.now());
    hits.set(key, recent);
    if (hits.size > 20_000) for (const [k, v] of hits) if (!v.some((t) => t > since)) hits.delete(k);
    return true;
  };
}

/** Reads a fetch response body, refusing more than max bytes. */
export async function readCapped(r: Response, max: number): Promise<string> {
  if (!r.body) return "";
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel(); throw new Error("too large"); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

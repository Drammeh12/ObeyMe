/**
 * ObeyMe: the server. Serves the unified AI API (/v1), the dashboard and its
 * API (/api), the receipt public key, and a health check.
 *
 *   PORT                 port (default 4700)
 *   OBEYME_HOST          address to listen on (127.0.0.1 behind a proxy on the same server)
 *   OBEYME_DATA_DIR      where the database and key files live
 *   OBEYME_DATA_KEY      the master key (32 bytes, base64); else a file in the data directory
 *   OBEYME_PUBLIC_URL    https://ai.yourorg.ng (sets Secure cookies and HSTS)
 *   TRUST_PROXY=1        behind a reverse proxy (Bash Cloud, Caddy, nginx)
 *   LUCENT_SHIELD_URL, LUCENT_SHIELD_APP_KEY   report security events to Lucent Shield
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { CSP, SECURITY_HEADERS, json, cookies } from "./http.ts";
import { HOSTED, inSpace, lookup, spaceExists, forEachSpace, companyCount } from "./db.ts";
import { sha256 } from "./crypto.ts";
import { seedLocalModel } from "./registry.ts";
import { gateway } from "./gateway.ts";
import { api } from "./api.ts";
import { setupCode } from "./auth.ts";
import { receiptPublicPem, receiptKeyId, receiptPqPublic } from "./crypto.ts";
import { expireOld } from "./actions.ts";
import * as shield from "./shield.ts";
import { lockout, LOCKOUT_PATH } from "./lockout.ts";
import * as backup from "./backup.ts";
import * as licence from "./licence.ts";

import { VERSION } from "./version.ts";
export { VERSION };
const UI = resolve(fileURLToPath(new URL("../ui/", import.meta.url)));
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".json": "application/json; charset=utf-8", ".bin": "application/octet-stream" };

function staticFile(res: ServerResponse, path: string): void {
  const name = path === "/" ? "index.html" : path === "/docs" ? "docs.html" : path === "/trust" ? "trust.html" : path === "/about" ? "about.html" : path === "/nitda" ? "nitda.html" : path === "/terms" ? "terms.html" : path === "/privacy" ? "privacy.html" : path.slice(1);
  const file = resolve(UI, name);
  if (!file.startsWith(UI + sep) || !existsSync(file) || name.split("/").some((p) => p.startsWith("."))) return json(res, 404, { error: "Not found." });
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Content-Security-Policy": CSP, "Cache-Control": extname(file) === ".html" ? "no-cache" : "public, max-age=300", ...SECURITY_HEADERS });
  res.end(readFileSync(file));
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://local");
  const path = url.pathname, method = req.method ?? "GET";
  if (path === LOCKOUT_PATH) return lockout(req, res);
  // Hosted: an agent's key says which company it belongs to.
  if (HOSTED && (path === "/v1" || path.startsWith("/v1/"))) {
    const key = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "").trim();
    const sid = key ? lookup("agent", sha256(key)) : null;
    if (await inSpace(sid ?? "main", () => gateway(req, res, path, method))) return;
  } else if (await gateway(req, res, path, method)) return;
  if (await api(req, res, url, path, method)) return;
  if (path === "/health") return json(res, 200, { ok: true, version: VERSION });
  if (path === "/.well-known/security.txt") { res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" }); res.end(`Contact: mailto:Saleem@bashcloud.io\nExpires: 2027-12-31T23:00:00.000Z\nPreferred-Languages: en\nPolicy: Please report security problems in ObeyMe privately to the address above. We reply within 72 hours and credit researchers who report in good faith.\n`); return; }
  const receiptKeyDoc = () => ({ keyId: receiptKeyId(), algorithm: "Ed25519", publicKey: receiptPublicPem(), postQuantum: receiptPqPublic() ? { algorithm: "ML-DSA-65", standard: "FIPS 204", publicKey: receiptPqPublic() } : null });
  if (path === "/.well-known/obeyme-receipt-key" && HOSTED) {
    const sid = url.searchParams.get("company") || cookies(req).om_space || "main";
    return inSpace(spaceExists(sid) ? sid : "main", () => json(res, 200, receiptKeyDoc(), { "Cache-Control": "public, max-age=3600" }));
  }
  if (path === "/.well-known/obeyme-receipt-key") return json(res, 200, receiptKeyDoc(), { "Cache-Control": "public, max-age=3600" });
  if (method !== "GET" && method !== "HEAD") return json(res, 405, { error: "Method not allowed." });
  return staticFile(res, path);
}

export function start(port = Number(process.env.PORT) || 4700) {
  const server = createServer((req, res) => {
    handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) json(res, 500, { error: "Something went wrong." }); else res.end(); });
  });
  server.headersTimeout = 65_000;
  server.requestTimeout = 120_000;
  const timer = setInterval(() => forEachSpace(expireOld, "expire"), 60_000);
  const backups = setInterval(() => forEachSpace(backup.due, "backup"), 3600_000);
  backups.unref();
  setTimeout(() => forEachSpace(backup.due, "backup"), 5_000).unref();
  timer.unref();
  licence.start()?.unref();
  server.listen(port, (process.env.OBEYME_HOST ?? "").trim() || undefined, () => {
    console.log(`ObeyMe v${VERSION} on http://localhost:${port}`);
    if (!HOSTED) { const seeded = seedLocalModel(); if (seeded) console.log(`  Connected the local model: ${seeded}`); }
    if (HOSTED) console.log(`  Hosted: anyone can create a company account; ${companyCount()} so far, each in its own space.`);
    const code = HOSTED ? null : setupCode();
    if (code) console.log(`  No owner yet. Open the dashboard and use this one-time setup code: ${code}`);
    if (shield.connected()) console.log(`  Reporting security events to Lucent Shield at ${shield.target()}`);
    if (licence.enabled()) console.log(`  Licence checks with the Bash Lucent Console at ${licence.target()} (basic facts only, hourly)`);
  });
  const stop = () => { shield.flush().finally(() => { shield.close(); process.exit(0); }); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start();

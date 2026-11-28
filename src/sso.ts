/**
 * Company sign-in: staff sign in to the dashboard with the login their
 * organisation already uses (Microsoft Entra ID, Google Workspace, Okta,
 * Keycloak, or any OpenID Connect provider).
 *
 * ObeyMe is the "relying party". It uses the authorisation code flow with
 * PKCE, a one-time state and nonce, and checks the ID token's signature
 * against the provider's published keys. No outside packages: Node's own
 * crypto checks RS256/384/512, PS256/384/512 and ES256/384/512. Tokens signed
 * with "none" or a shared secret (HS256) are refused.
 *
 * Who may come in: a person already in ObeyMe (matched once by email, then by
 * the provider's permanent id), a person with a pending invitation, or, if the
 * owner chose it, anyone from an allowed email domain with a starting role.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, createPublicKey, randomBytes, verify as cryptoVerify, constants } from "node:crypto";
import { setting, setSetting } from "./db.ts";
import { seal, open, sameText } from "./crypto.ts";
import { guardUrl } from "./netguard.ts";
import { HttpError, HTTPS, PUBLIC_URL, readCapped, cookies, sessionCookie, withSpaceCookie, SECURITY_HEADERS, clean } from "./http.ts";
import * as auth from "./auth.ts";
import { issue } from "./receipts.ts";
import * as shield from "./shield.ts";

export interface SsoConfig {
  issuer: string; clientId: string; clientSecret: string | null; // sealed
  domains: string[]; autoJoin: auth.Role | null; ssoOnly: boolean; trustMfa: boolean; label: string;
  by: string; at: string;
}

const ALLOW_HTTP = process.env.OBEYME_ALLOW_HTTP === "1";
const JOIN_ROLES: auth.Role[] = ["viewer", "approver", "auditor"];

export const config = (): SsoConfig | null => setting<SsoConfig | null>("sso", null);
export const enabled = () => !!config();

/** What the dashboard may see: never the secret. */
export function publicConfig(host?: string) {
  const c = config();
  return {
    enabled: !!c, redirectUri: redirectUri(host),
    config: c ? { issuer: c.issuer, clientId: c.clientId, hasSecret: !!c.clientSecret, domains: c.domains, autoJoin: c.autoJoin, ssoOnly: c.ssoOnly, trustMfa: c.trustMfa, label: c.label, by: c.by, at: c.at } : null,
  };
}

/** The address to register with the provider. */
export function redirectUri(host?: string): string {
  if (PUBLIC_URL) return `${PUBLIC_URL}/api/sso/callback`;
  return `${HTTPS ? "https" : "http"}://${host || "localhost"}/api/sso/callback`;
}

function checkIssuer(v: unknown): string {
  const s = clean(v, 300).replace(/\/+$/, "");
  let u: URL;
  try { u = new URL(s); } catch { throw new HttpError(400, "The issuer must be a web address, such as https://login.microsoftonline.com/<tenant>/v2.0.", "bad_issuer"); }
  if (u.protocol !== "https:" && !(ALLOW_HTTP && u.protocol === "http:")) throw new HttpError(400, "The issuer must start with https://.", "bad_issuer");
  if (u.username || u.password || u.search || u.hash) throw new HttpError(400, "The issuer address must not contain a login, a query or a fragment.", "bad_issuer");
  return s;
}

export function save(b: any, by: auth.User): SsoConfig {
  const old = config();
  const issuer = checkIssuer(b.issuer);
  const clientId = clean(b.clientId, 300);
  if (!clientId) throw new HttpError(400, "Enter the client id (application id) from your company login.", "bad_client");
  const domains = [...new Set((Array.isArray(b.domains) ? b.domains : String(b.domains ?? "").split(/[\s,;]+/))
    .map((d: unknown) => String(d).trim().toLowerCase().replace(/^@/, "")).filter(Boolean))] as string[];
  if (!domains.length) throw new HttpError(400, "Add at least one email domain people sign in from, such as yourbank.ng.", "bad_domains");
  if (domains.some((d) => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) || domains.length > 20) throw new HttpError(400, "Email domains look like yourbank.ng, separated by commas.", "bad_domains");
  const autoJoin = b.autoJoin ? String(b.autoJoin) as auth.Role : null;
  if (autoJoin && !JOIN_ROLES.includes(autoJoin)) throw new HttpError(400, "New people may join as viewer, approver or auditor, or only by invitation.", "bad_role");
  const secretIn = typeof b.clientSecret === "string" ? b.clientSecret.trim() : "";
  const clientSecret = secretIn ? seal(secretIn.slice(0, 1000), "sso") : (old && old.issuer === issuer && old.clientId === clientId ? old.clientSecret : null);
  const c: SsoConfig = {
    issuer, clientId, clientSecret, domains, autoJoin, ssoOnly: !!b.ssoOnly, trustMfa: !!b.trustMfa,
    label: clean(b.label, 40) || "company login", by: by.name, at: new Date().toISOString(),
  };
  setSetting("sso", c);
  discoveryCache.delete(issuer);
  return c;
}
export function remove(): void { setSetting("sso", null); }

// ---------- talking to the provider ----------
interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; token_endpoint_auth_methods_supported?: string[]; code_challenge_methods_supported?: string[] }
const discoveryCache = new Map<string, { at: number; d: Discovery }>();
const jwksCache = new Map<string, { at: number; keys: any[] }>();
const HOUR = 3600_000;

async function getJson(url: string, init: RequestInit = {}): Promise<any> {
  const u = new URL(url);
  if (u.protocol !== "https:" && !(ALLOW_HTTP && u.protocol === "http:")) throw new HttpError(502, `The company login gave an address that is not https: ${u.origin}.`, "sso_insecure");
  await guardUrl(url, "Company login");
  let r: Response;
  try { r = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(10_000) }); }
  catch (e) { throw new HttpError(502, `Could not reach the company login (${u.host}): ${(e as Error).message}.`, "sso_unreachable"); }
  const text = await readCapped(r, 512 * 1024);
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* handled below */ }
  if (!r.ok) throw new HttpError(502, `The company login answered ${r.status}${body?.error ? ` (${clean(body.error, 80)}${body.error_description ? `: ${clean(body.error_description, 200)}` : ""})` : ""}.`, "sso_error");
  if (!body || typeof body !== "object") throw new HttpError(502, "The company login did not answer in the expected format.", "sso_error");
  return body;
}

export async function discover(issuer: string, fresh = false): Promise<Discovery> {
  const hit = discoveryCache.get(issuer);
  if (hit && !fresh && Date.now() - hit.at < HOUR) return hit.d;
  const d = await getJson(`${issuer}/.well-known/openid-configuration`);
  // The provider must say it is the issuer we were told to trust, exactly.
  if (d.issuer !== issuer) throw new HttpError(502, `The company login says its issuer is "${clean(d.issuer, 200)}", not "${issuer}". Check the issuer address.`, "sso_issuer_mismatch");
  for (const k of ["authorization_endpoint", "token_endpoint", "jwks_uri"]) if (typeof d[k] !== "string") throw new HttpError(502, `The company login's settings have no ${k}.`, "sso_error");
  discoveryCache.set(issuer, { at: Date.now(), d });
  return d;
}

async function keys(jwksUri: string, fresh: boolean): Promise<any[]> {
  const hit = jwksCache.get(jwksUri);
  // Refetch at most once a minute when a key is unknown, so a flood of bad tokens cannot hammer the provider.
  if (hit && (!fresh || Date.now() - hit.at < 60_000) && Date.now() - hit.at < HOUR) return hit.keys;
  const body = await getJson(jwksUri);
  const list = Array.isArray(body.keys) ? body.keys : [];
  jwksCache.set(jwksUri, { at: Date.now(), keys: list });
  return list;
}

// ---------- checking the ID token ----------
const ALGS: Record<string, { hash: string; kty: string; pss?: boolean; ec?: boolean }> = {
  RS256: { hash: "sha256", kty: "RSA" }, RS384: { hash: "sha384", kty: "RSA" }, RS512: { hash: "sha512", kty: "RSA" },
  PS256: { hash: "sha256", kty: "RSA", pss: true }, PS384: { hash: "sha384", kty: "RSA", pss: true }, PS512: { hash: "sha512", kty: "RSA", pss: true },
  ES256: { hash: "sha256", kty: "EC", ec: true }, ES384: { hash: "sha384", kty: "EC", ec: true }, ES512: { hash: "sha512", kty: "EC", ec: true },
};
const b64json = (s: string) => { try { return JSON.parse(Buffer.from(s, "base64url").toString("utf8")); } catch { return null; } };
const bad = (why: string) => new HttpError(401, `The company login's answer could not be trusted: ${why}.`, "sso_bad_token");

export async function verifyIdToken(idToken: string, c: { issuer: string; clientId: string }, d: Discovery, nonce: string, nowMs = Date.now()): Promise<any> {
  const parts = String(idToken).split(".");
  if (parts.length !== 3) throw bad("not a signed token");
  const header = b64json(parts[0]), claims = b64json(parts[1]);
  if (!header || !claims) throw bad("unreadable token");
  const alg = ALGS[header.alg];
  if (!alg) throw bad(`signing method "${clean(header.alg, 20)}" is not accepted`);
  const pick = (list: any[]) => list.filter((k) => k.kty === alg.kty && (!k.use || k.use === "sig") && (!k.alg || k.alg === header.alg) && (!header.kid || k.kid === header.kid));
  let candidates = pick(await keys(d.jwks_uri, false));
  if (!candidates.length) candidates = pick(await keys(d.jwks_uri, true)); // the provider may have rotated its keys
  if (!candidates.length) throw bad("no matching signing key published by the provider");
  const data = Buffer.from(`${parts[0]}.${parts[1]}`), sig = Buffer.from(parts[2], "base64url");
  const ok = candidates.some((jwk) => {
    try {
      const key = createPublicKey({ key: jwk, format: "jwk" });
      return cryptoVerify(alg.hash, data, alg.pss ? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST } : alg.ec ? { key, dsaEncoding: "ieee-p1363" } : key, sig);
    } catch { return false; }
  });
  if (!ok) throw bad("signature does not match");
  if (claims.iss !== c.issuer) throw bad("issued by someone else");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(c.clientId)) throw bad("made for another application");
  if (aud.length > 1 && claims.azp !== c.clientId) throw bad("made for another application");
  const t = Math.floor(nowMs / 1000), skew = 120;
  if (typeof claims.exp !== "number" || claims.exp + skew < t) throw bad("expired");
  if (typeof claims.iat === "number" && claims.iat - skew > t) throw bad("issued in the future");
  if (typeof claims.nbf === "number" && claims.nbf - skew > t) throw bad("not valid yet");
  if (typeof claims.nonce !== "string" || !sameText(claims.nonce, nonce)) throw bad("not the answer to this sign-in");
  if (typeof claims.sub !== "string" || !claims.sub) throw bad("no person id");
  return claims;
}

// ---------- the sign-in itself ----------
interface Pending { state: string; nonce: string; verifier: string; exp: number }
const pending = new Map<string, Pending>();
const MAX_PENDING = 5000;
function sweep() { const t = Date.now(); for (const [k, v] of pending) if (v.exp < t) pending.delete(k); }
const ssoCookie = (v: string, maxAge: number) => `om_sso=${v}; Path=/api/sso; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${HTTPS ? "; Secure" : ""}`;
const b64 = (n: number) => randomBytes(n).toString("base64url");

export async function start(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const c = config();
  if (!c) throw new HttpError(404, "Company sign-in is not set up.", "sso_off");
  const d = await discover(c.issuer);
  sweep();
  if (pending.size >= MAX_PENDING) throw new HttpError(429, "Too many sign-ins in progress. Try again in a few minutes.", "rate_limited");
  const p: Pending = { state: b64(24), nonce: b64(24), verifier: b64(48), exp: Date.now() + 10 * 60_000 };
  const key = b64(24);
  pending.set(key, p);
  const u = new URL(d.authorization_endpoint);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", c.clientId);
  u.searchParams.set("redirect_uri", redirectUri(req.headers.host));
  u.searchParams.set("scope", "openid email profile");
  u.searchParams.set("state", p.state);
  u.searchParams.set("nonce", p.nonce);
  u.searchParams.set("code_challenge", createHash("sha256").update(p.verifier).digest("base64url"));
  u.searchParams.set("code_challenge_method", "S256");
  res.writeHead(302, { ...SECURITY_HEADERS, Location: u.toString(), "Set-Cookie": ssoCookie(key, 600), "Cache-Control": "no-store" });
  res.end();
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
/** A small page. After success it moves on to the dashboard from our own site, so the Strict session cookie is sent. */
function page(res: ServerResponse, status: number, title: string, text: string, headers: Record<string, string | string[]> = {}, go = false): void {
  res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${go ? '<meta http-equiv="refresh" content="0;url=/">' : ""}<title>${esc(title)} | ObeyMe</title><link rel="stylesheet" href="/styles.css"></head><body><main class="auth"><div class="box card"><h1>${esc(title)}</h1><p>${esc(text)}</p><p><a class="btn" href="/">${go ? "Continue" : "Back to sign in"}</a></p></div></main></body></html>`);
}

const MFA = ["mfa", "otp", "hwk", "swk", "fido", "sms", "face", "fpt", "iris", "retina", "sc", "tel"];

export async function callback(req: IncomingMessage, res: ServerResponse, url: URL, ip: string): Promise<void> {
  const clear = ssoCookie("", 0);
  const key = cookies(req).om_sso ?? "";
  const p = key ? pending.get(key) : undefined;
  if (key) pending.delete(key); // one use only
  let email = "";
  try {
    const c = config();
    if (!c) throw new HttpError(404, "Company sign-in is not set up.", "sso_off");
    if (url.searchParams.get("error")) throw new HttpError(401, `The company login refused: ${clean(url.searchParams.get("error_description") || url.searchParams.get("error"), 200)}.`, "sso_refused");
    const state = url.searchParams.get("state") ?? "", code = url.searchParams.get("code") ?? "";
    if (!p || p.exp < Date.now() || !state || !sameText(state, p.state)) throw new HttpError(400, "This sign-in link is old or was not started here. Start again from the sign-in page.", "sso_state");
    if (!code) throw new HttpError(400, "The company login did not send a sign-in code.", "sso_no_code");

    const d = await discover(c.issuer);
    const secret = c.clientSecret ? open(c.clientSecret, "sso") : "";
    const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri(req.headers.host), code_verifier: p.verifier });
    const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
    const basic = (d.token_endpoint_auth_methods_supported ?? ["client_secret_basic"]).includes("client_secret_basic");
    if (secret && basic) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(c.clientId)}:${encodeURIComponent(secret)}`).toString("base64")}`;
    else { form.set("client_id", c.clientId); if (secret) form.set("client_secret", secret); }
    const tok = await getJson(d.token_endpoint, { method: "POST", headers, body: form.toString() });
    if (typeof tok.id_token !== "string") throw new HttpError(502, "The company login did not send an ID token.", "sso_error");
    const claims = await verifyIdToken(tok.id_token, c, d, p.nonce);

    email = String(claims.email || claims.preferred_username || claims.upn || "").trim().toLowerCase();
    if (claims.email_verified === false) throw new HttpError(403, "Your company login says this email address is not verified.", "sso_unverified");
    if (!auth.validEmail(email)) throw new HttpError(403, "Your company login did not share an email address. Ask your IT team to include the email claim.", "sso_no_email");
    const domain = email.split("@")[1];
    if (!c.domains.includes(domain)) throw new HttpError(403, `People from ${domain} cannot sign in here.`, "sso_domain");

    const name = clean(claims.name || [claims.given_name, claims.family_name].filter(Boolean).join(" "), 80);
    let user = auth.userBySso(c.issuer, claims.sub);
    let how = "";
    if (!user) {
      const existing = auth.userByEmail(email);
      if (existing) {
        if (existing.company) throw new HttpError(403, "This email is already linked to a different company account. Ask an admin.", "sso_conflict");
        auth.linkSso(existing.id, c.issuer, claims.sub);
        user = auth.userById(existing.id)!;
        how = `${user.name} linked their ObeyMe account to the company login.`;
      } else {
        const role = auth.takeInvite(email) ?? c.autoJoin;
        if (!role) throw new HttpError(403, "You are not a member of this ObeyMe yet. Ask an admin to invite you.", "sso_not_member");
        user = auth.createSsoUser(email, name, role, c.issuer, claims.sub);
        how = `${user.name} joined as ${role} with the company login.`;
      }
    }
    if (user.disabled) throw new HttpError(403, "Your access has been removed. Ask an admin.", "disabled");
    if (how) issue({ kind: "admin.sso-joined", decision: "RECORD", reason: how, policy: "administration", actor: { id: user.id, email: user.email } });

    const amr: string[] = Array.isArray(claims.amr) ? claims.amr.map(String) : [];
    const twoStep = c.trustMfa && amr.some((m) => MFA.includes(m));
    const t = auth.startSession(user.id, ip, twoStep);
    if (twoStep) shield.loginOk(ip, email);
    page(res, 200, "Signed in", `Welcome, ${user.name}.${twoStep ? "" : " One more step: your ObeyMe two-step code."}`, { "Set-Cookie": withSpaceCookie([clear, sessionCookie(t, auth.SESSION_SECONDS)]) }, true);
  } catch (e) {
    const err = e instanceof HttpError ? e : new HttpError(500, "Something went wrong. It was recorded on the server.", "internal");
    if (!(e instanceof HttpError)) console.error("sso:", e);
    if (err.status === 401 || err.status === 403) shield.loginFailed(ip, email || "company-login");
    page(res, err.status, "Could not sign you in", err.message, { "Set-Cookie": clear });
  }
}

/** For the settings page: can ObeyMe reach the provider and read its settings? */
export async function test(issuerIn: unknown): Promise<{ ok: boolean; issuer: string; authorization?: string; error?: string }> {
  const issuer = checkIssuer(issuerIn);
  try {
    const d = await discover(issuer, true);
    await keys(d.jwks_uri, true);
    return { ok: true, issuer, authorization: new URL(d.authorization_endpoint).host };
  } catch (e) { return { ok: false, issuer, error: (e as Error).message }; }
}

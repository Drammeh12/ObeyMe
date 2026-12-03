/**
 * ObeyMe Vault: tokenization for data sovereignty.
 *
 * Banks, fintechs and hospitals use software run abroad (CRMs, analytics, email, support desks) but
 * must not send customers' identifiers out of Nigeria. The Vault keeps the real BVN, NIN, card, account
 * number, phone, email or name here, sealed, and gives the other system a token in its place.
 *
 *   POST /v1/vault/tokenize          text or JSON in; the same back, with tokens in place of identifiers
 *   POST /v1/vault/detokenize        tokens back to the real values (only agents allowed to)
 *   POST /v1/vault/forward/:name     send JSON to a registered outside service, tokenized on the way out
 *
 * Tokens keep the shape of what they replace, so the other system still accepts them:
 *   BVN, NIN    11 digits starting 99 (real BVNs start 22)
 *   account     10 digits starting 99
 *   phone       0990 and 7 digits (no Nigerian network uses 0990)
 *   card        16 digits starting 9999, keeping the real last four, and failing the card check on purpose
 *   email       tok-xxxxxxxxxx@token.invalid (a domain that can never receive mail)
 *   names       CUSTOMER-K7Q2M9XA (the tag from the sensitive-names list, then 8 letters and digits)
 * The same value always gets the same token, so the other system can still count, join and search.
 * Tokens are worthless outside: only this ObeyMe can turn them back, and every turn-back is a signed receipt.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { db, now } from "./db.ts";
import { seal, open, fingerprint, id as newId } from "./crypto.ts";
import { HttpError, json, readJson, readCapped, clean } from "./http.ts";
import { scanWith, levelOfKind, summarise, LABEL, type Kind, type Word, type Finding } from "./detect.ts";
import { checkUrl, LOCATION_TEXT, type Agent, type Location } from "./registry.ts";
import { guardUrl } from "./netguard.ts";
import { issue } from "./receipts.ts";
import * as install from "./location.ts";

type VKind = Exclude<Kind, "attachment">;
const FIELD_KINDS: Record<string, VKind> = { bvn: "bvn", nin: "nin", phone: "phone", account: "account", card: "card", email: "email", name: "word" };

const B32 = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** n digits from a hex string, without bias. */
function digits(seed: string, n: number): string {
  let out = "", hex = seed, i = 0;
  while (out.length < n) {
    if (i + 2 > hex.length) hex += fingerprint(hex);
    const b = parseInt(hex.slice(i, i + 2), 16);
    i += 2;
    if (b < 250) out += String(b % 10);
  }
  return out;
}
function letters(hex: string, n: number): string {
  let out = "";
  for (let i = 0; out.length < n; i += 2) out += B32[parseInt(hex.slice(i, i + 2), 16) % 32];
  return out;
}
function luhnOk(d: string): boolean {
  let sum = 0, alt = false;
  for (let i = d.length - 1; i >= 0; i--) { let n = d.charCodeAt(i) - 48; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; }
  return sum % 10 === 0;
}

/** The value as it is compared: digits only for numbers, one phone format, lower case for emails and names. */
function normal(kind: VKind, value: string): string {
  if (kind === "email" || kind === "word") return value.trim().toLowerCase().replace(/\s+/g, " ");
  let d = value.replace(/\D/g, "");
  if (kind === "phone" && d.startsWith("234")) d = "0" + d.slice(3);
  return d;
}

function shape(kind: VKind, tag: string, real: string, seed: string): string {
  switch (kind) {
    case "bvn":
    case "nin": return "99" + digits(seed, 9);
    case "account": return "99" + digits(seed, 8);
    case "phone": return "0990" + digits(seed, 7);
    case "card": {
      const last4 = real.slice(-4).padStart(4, "0");
      let t = "9999" + digits(seed, 8) + last4;
      if (luhnOk(t)) t = t.slice(0, 11) + String((Number(t[11]) + 1) % 10) + t.slice(12); // never a valid card number
      return t;
    }
    case "email": return `tok-${seed.slice(0, 10)}@token.invalid`;
    default: return `${(tag || "NAME").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 12) || "NAME"}-${letters(seed, 8)}`;
  }
}

const TOKEN_RE = /\b99\d{8,9}\b|\b0990\d{7}\b|\b9999\d{12}\b|\btok-[0-9a-f]{10}@token\.invalid\b|\b[A-Z]{2,12}-[A-Z2-9]{8}\b/g;
const isToken = (t: string) => !!db.prepare("SELECT 1 FROM vault_tokens WHERE token = ?").get(t);

/** Thrown when this installation may not keep a value of this level (it runs outside Nigeria). */
function mayKeep(kind: VKind): void {
  const no = install.refuses(levelOfKind(kind));
  if (no) throw new HttpError(403, `The Vault keeps the real ${LABEL[kind]}, and ${no.replace(/^This ObeyMe installation/, "this installation")}`, "level_not_allowed_here");
}

/** The token for one value, made the first time it is seen. */
export function tokenFor(kind: VKind, value: string, tag = ""): { token: string; fresh: boolean } {
  const n = normal(kind, value);
  if (!n) throw new HttpError(400, "Nothing to tokenize.", "empty");
  const finger = fingerprint(`vault:${kind}:${kind === "word" ? tag.toLowerCase() : ""}:${n}`);
  const found = db.prepare("SELECT token FROM vault_tokens WHERE finger = ?").get(finger) as any;
  if (found) return { token: found.token, fresh: false };
  mayKeep(kind);
  for (let attempt = 0; attempt < 20; attempt++) {
    const t = shape(kind, tag, n, fingerprint(`vault-token:${attempt}:${finger}`));
    if (isToken(t)) continue;
    db.prepare("INSERT INTO vault_tokens (token, kind, finger, sealed, created_at) VALUES (?, ?, ?, ?, ?)").run(t, kind, finger, seal(value.trim(), `vault:${t}`), now());
    return { token: t, fresh: true };
  }
  throw new HttpError(500, "Could not make a unique token.", "token_space");
}

export interface Result { found: Finding[]; fresh: number }

/** Replaces every identifier and listed name in the text with its token. Tokens already in the text are left alone. */
export function tokenizeText(text: string, words: Word[], r: Result): string {
  const hits = scanWith(text, words);
  let out = "", at = 0;
  const seen: { type: Kind; count: number }[] = [];
  for (const h of hits) {
    if (h.kind === "attachment") continue;
    const value = text.slice(h.start, h.end);
    if (isToken(value.trim())) continue;
    const { token, fresh } = tokenFor(h.kind as VKind, value, h.tag ?? "");
    if (fresh) r.fresh++;
    seen.push({ type: h.kind, count: 1 });
    out += text.slice(at, h.start) + token;
    at = h.end;
  }
  for (const s of seen) {
    const f = r.found.find((x) => x.type === s.type);
    if (f) f.count++; else r.found.push({ type: s.type, count: 1 });
  }
  return out + text.slice(at);
}

/**
 * Tokenizes JSON: every text value is scanned, and fields named in `fields` are tokenized whole
 * ({"full_name": "name", "customer_bvn": "bvn"}), for values the scanner can't recognise alone, like names.
 */
export function tokenizeJson(v: unknown, fields: Record<string, VKind>, words: Word[], r: Result, key = "", depth = 0): unknown {
  if (depth > 30) throw new HttpError(400, "The data is nested too deeply.", "too_deep");
  const whole = key ? fields[key] : undefined;
  if (whole && (typeof v === "string" || typeof v === "number") && String(v).trim()) {
    const tag = whole === "word" ? nameTag(key) : "";
    const { token, fresh } = tokenFor(whole, String(v), tag);
    if (fresh) r.fresh++;
    const f = r.found.find((x) => x.type === whole);
    if (f) f.count++; else r.found.push({ type: whole, count: 1 });
    return token;
  }
  if (typeof v === "string") return tokenizeText(v, words, r);
  if (Array.isArray(v)) return v.map((x) => tokenizeJson(x, fields, words, r, key, depth + 1));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = tokenizeJson(x, fields, words, r, k, depth + 1);
    return out;
  }
  return v;
}

/** "customer_name" gives CUSTOMER tokens; "full_name", "first_name" or "name" give NAME tokens. */
function nameTag(key: string): string {
  const base = key.replace(/[_-]?name$/i, "").toLowerCase();
  return !base || ["full", "first", "last", "given", "family", "sur", "middle", "display"].includes(base) ? "name" : base;
}

/** Puts the real values back for every token in the text. */
export function detokenizeText(text: string, r: { restored: number }): string {
  return text.replace(TOKEN_RE, (t) => {
    const row = db.prepare("SELECT sealed FROM vault_tokens WHERE token = ?").get(t) as any;
    if (!row) return t;
    r.restored++;
    db.prepare("UPDATE vault_tokens SET last_used_at = ? WHERE token = ?").run(now(), t);
    return open(row.sealed, `vault:${t}`);
  });
}
export function detokenizeJson(v: unknown, r: { restored: number }, depth = 0): unknown {
  if (depth > 30) return v;
  if (typeof v === "string") return detokenizeText(v, r);
  if (Array.isArray(v)) return v.map((x) => detokenizeJson(x, r, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, detokenizeJson(x, r, depth + 1)]));
  return v;
}

function readFields(raw: unknown): Record<string, VKind> {
  const out: Record<string, VKind> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const kind = FIELD_KINDS[String(v).toLowerCase()];
    if (!kind) throw new HttpError(400, `fields.${k}: use one of bvn, nin, phone, account, card, email, name.`, "bad_field");
    out[k] = kind;
  }
  return out;
}

// ---------------- destinations ----------------
export interface Destination { id: string; name: string; url: string; location: Location; restore: boolean; hasHeaders: boolean; createdAt: string }
const toDest = (r: any): Destination => ({ id: r.id, name: r.name, url: r.url, location: r.location, restore: !!r.restore, hasHeaders: !!r.headers, createdAt: r.created_at });
export const destinations = (): Destination[] => (db.prepare("SELECT * FROM vault_destinations ORDER BY name").all() as any[]).map(toDest);
const destinationByName = (n: string) => { const r = db.prepare("SELECT * FROM vault_destinations WHERE name = ?").get(n) as any; return r ? { d: toDest(r), headers: r.headers ? JSON.parse(open(r.headers, `vault-dest:${r.id}`)) as Record<string, string> : {} } : null; };

export function addDestination(b: any): Destination {
  const name = clean(b.name, 40).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{1,39}$/.test(name)) throw new HttpError(400, "Name: lower case letters, numbers, dots or dashes, like crm or zendesk.tickets.", "bad_name");
  if (db.prepare("SELECT 1 FROM vault_destinations WHERE name = ?").get(name)) throw new HttpError(409, "There is already a destination with that name.", "exists");
  const location: Location = ["on_premises", "nigeria", "outside"].includes(b.location) ? b.location : "outside";
  const url = checkUrl(b.url, "Address", location === "on_premises");
  const headers: Record<string, string> = {};
  if (b.headers && typeof b.headers === "object") {
    for (const [k, v] of Object.entries(b.headers)) {
      if (!/^[A-Za-z0-9-]{1,60}$/.test(k) || /^(host|content-length|connection|transfer-encoding)$/i.test(k)) throw new HttpError(400, `Header ${k} is not allowed.`, "bad_header");
      headers[k] = clean(v, 2000);
    }
  }
  const did = newId("vdst");
  db.prepare("INSERT INTO vault_destinations (id, name, url, location, headers, restore, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(did, name, url, location, Object.keys(headers).length ? seal(JSON.stringify(headers), `vault-dest:${did}`) : "", b.restore ? 1 : 0, now());
  return toDest(db.prepare("SELECT * FROM vault_destinations WHERE id = ?").get(did));
}
export const removeDestination = (did: string) => db.prepare("DELETE FROM vault_destinations WHERE id = ?").run(did).changes > 0;

export function stats() {
  const byKind = db.prepare("SELECT kind, COUNT(*) AS n FROM vault_tokens GROUP BY kind ORDER BY n DESC").all() as any[];
  return {
    tokens: byKind.reduce((s, r) => s + r.n, 0),
    byKind: byKind.map((r) => ({ type: r.kind, label: LABEL[r.kind as Kind] ?? r.kind, count: r.n })),
    canKeepLevel3: install.refuses(3) === null,
    installation: install.facts(),
  };
}

// ---------------- the API agents use ----------------
const agentOf = (a: Agent) => ({ id: a.id, name: a.name, owner: a.ownerName, department: a.department });

/** Handles /v1/vault/... for an agent that already passed the gateway's checks. */
export async function handle(req: IncomingMessage, res: ServerResponse, a: Agent, path: string, method: string, words: Word[]): Promise<boolean> {
  if (!path.startsWith("/v1/vault/")) return false;
  const deny = (why: string, code: string) => {
    const rc = issue({ kind: "vault.refused", decision: "DENY", reason: why, policy: "vault", agent: agentOf(a) });
    json(res, 403, { error: { message: why, type: "invalid_request_error", code } }, { "X-ObeyMe-Receipt": rc.id });
    return true;
  };
  if (method !== "POST") throw new HttpError(405, "Use POST.", "method");
  if (a.vault === "none") return deny(`${a.name} has no Vault access. An administrator can give it access on the Agents page.`, "vault_not_allowed");
  const b = await readJson(req);

  if (path === "/v1/vault/tokenize") {
    const r: Result = { found: [], fresh: 0 };
    const out = b.data !== undefined ? { data: tokenizeJson(b.data, readFields(b.fields), words, r) } : { text: tokenizeText(String(b.text ?? ""), words, r) };
    const total = r.found.reduce((s, f) => s + f.count, 0);
    const rc = issue({ kind: "vault.tokenize", decision: "ALLOW", reason: `${a.name} replaced ${total} identifier${total === 1 ? "" : "s"} with tokens (${r.fresh} new).`, policy: "vault", agent: agentOf(a), sensitive: r.found });
    return json(res, 200, { ...out, found: r.found, newTokens: r.fresh }, { "X-ObeyMe-Receipt": rc.id }), true;
  }

  if (path === "/v1/vault/detokenize") {
    if (a.vault !== "detokenize") return deny(`${a.name} may turn identifiers into tokens, but not back. An administrator can allow it.`, "detokenize_not_allowed");
    const r = { restored: 0 };
    const out = b.data !== undefined ? { data: detokenizeJson(b.data, r) } : { text: detokenizeText(String(b.text ?? ""), r) };
    const rc = issue({ kind: "vault.detokenize", decision: "ALLOW", reason: `${a.name} turned ${r.restored} token${r.restored === 1 ? "" : "s"} back into real values.`, policy: "vault", agent: agentOf(a), detail: { restored: r.restored } });
    return json(res, 200, { ...out, restored: r.restored }, { "X-ObeyMe-Receipt": rc.id }), true;
  }

  const fm = path.match(/^\/v1\/vault\/forward\/([a-z0-9][a-z0-9._-]{1,39})$/);
  if (fm) {
    const dest = destinationByName(fm[1]);
    if (!dest) throw new HttpError(404, `No destination called ${fm[1]}. An administrator adds destinations on the Vault page.`, "not_found");
    const r: Result = { found: [], fresh: 0 };
    const body = tokenizeJson(b.data ?? b, readFields(b.fields), words, r);
    await guardUrl(dest.d.url, "Destination");
    let status = 502, answer: unknown = { error: "The destination could not be reached." };
    try {
      const up = await fetch(dest.d.url, { method: "POST", headers: { ...dest.headers, "content-type": "application/json", "user-agent": "ObeyMe-Vault" }, body: JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(30_000) });
      status = up.status;
      const text = await readCapped(up, 2 * 1024 * 1024);
      try { answer = JSON.parse(text); } catch { answer = { text }; }
    } catch (e) {
      answer = { error: `The destination could not be reached: ${(e as Error).message}` };
    }
    const back = { restored: 0 };
    if (dest.d.restore && a.vault === "detokenize") answer = detokenizeJson(answer, back);
    const total = r.found.reduce((s, f) => s + f.count, 0);
    const rc = issue({ kind: "vault.forward", decision: status < 400 ? "ALLOW" : "RECORD", reason: `${a.name} sent data to ${dest.d.name} (${LOCATION_TEXT[dest.d.location]}) with ${total} identifier${total === 1 ? "" : "s"} replaced by tokens.${back.restored ? ` ${back.restored} restored in the answer.` : ""}`,
      policy: "vault", agent: agentOf(a), sensitive: r.found, route: { provider: dest.d.name, location: LOCATION_TEXT[dest.d.location], model: "" }, detail: { status, restored: back.restored } });
    return json(res, status === 204 || status === 304 || status < 200 ? 200 : status, answer, { "X-ObeyMe-Receipt": rc.id, "X-ObeyMe-Tokenized": String(total) }), true;
  }
  throw new HttpError(404, "Unknown Vault endpoint. Use /v1/vault/tokenize, /v1/vault/detokenize or /v1/vault/forward/<name>.", "not_found");
}

/** For the console: try tokenizing a piece of text (an administrator checking how it works). */
export function tryText(text: string, words: Word[]): { text: string; found: (Finding & { label: string })[]; fresh: number } {
  const r: Result = { found: [], fresh: 0 };
  const out = tokenizeText(text.slice(0, 20_000), words, r);
  return { text: out, found: r.found.map((f) => ({ ...f, label: LABEL[f.type] })), fresh: r.fresh };
}

export { summarise };

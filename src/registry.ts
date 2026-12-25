/**
 * What an organisation registers: AI providers and their models, agents, the
 * tools agents may use, and what each agent may do with each tool.
 *
 * Rules checked here, when something is saved:
 *  - A provider outside the chosen country (see packs.ts) may carry at most
 *    Level 2 data, and Level 2 only with an authorisation reference. Level 3
 *    and 4 data can only go to providers in the country or on the
 *    organisation's own premises.
 *  - Provider API keys and tool secrets are sealed with the master key and are
 *    never sent back to a browser or an agent.
 *  - Agent keys are shown once and stored only as hashes.
 *  - A new agent may do nothing with any tool until someone grants it.
 */
import * as packs from "./packs.ts";
const lc = packs.lc;
import { allowOneMore } from "./quota.ts";
import { db, tx, now } from "./db.ts";
import { seal, open, sha256, token, id as newId } from "./crypto.ts";
import { HttpError, clean } from "./http.ts";
import type { User } from "./auth.ts";
import * as install from "./location.ts";

export type Location = "on_premises" | "nigeria" | "outside";
/** Where a provider processes data, in the words of the chosen country pack ("In Nigeria", "In your country"). */
export const LOCATION_TEXT = new Proxy({ on_premises: "", nigeria: "", outside: "" } as Record<Location, string>, {
  get: (_t, k) => (typeof k === "string" ? packs.placeText(k) : undefined),
});
export const LEVEL_TEXT: Record<number, string> = {
  1: "Level 1: open",
  2: "Level 2: sensitive",
  3: "Level 3: highly sensitive",
  4: "Level 4: classified",
};

function level(v: unknown, what = "data level"): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 4) throw new HttpError(400, `Choose a ${what} from 1 to 4.`, "bad_level");
  return n;
}

/** Addresses that must never be reached: cloud metadata services and link-local ranges. */
export function checkUrl(raw: unknown, what: string, allowHttp: boolean): string {
  let u: URL;
  try { u = new URL(String(raw ?? "").trim()); } catch { throw new HttpError(400, `${what}: enter a full address starting with https://`, "bad_url"); }
  // OBEYME_ALLOW_HTTP=1 is for automated tests on one machine only.
  if (u.protocol !== "https:" && !((allowHttp || process.env.OBEYME_ALLOW_HTTP === "1") && u.protocol === "http:")) throw new HttpError(400, `${what}: the address must start with https://${allowHttp ? " (or http:// on your own network)" : ""}.`, "bad_url");
  if (u.username || u.password) throw new HttpError(400, `${what}: do not put a user name or password in the address.`, "bad_url");
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (/^169\.254\./.test(h) || /^fe80:/i.test(h) || h === "metadata.google.internal" || h === "metadata" || h === "100.100.100.200" || h === "fd00:ec2::254") throw new HttpError(400, `${what}: that address is a cloud metadata service and is blocked.`, "blocked_url");
  return u.toString().replace(/\/+$/, "");
}

// ---------------- providers and models ----------------
export interface Provider { id: string; name: string; baseUrl: string; hasKey: boolean; location: Location; maxLevel: number; authorisationRef: string | null; enabled: boolean; lastOkAt: string | null; lastError: string | null }
const toProvider = (r: any): Provider => ({ id: r.id, name: r.name, baseUrl: r.base_url, hasKey: !!r.api_key, location: r.location, maxLevel: r.max_level, authorisationRef: r.authorisation_ref, enabled: !!r.enabled, lastOkAt: r.last_ok_at, lastError: r.last_error });
export const providers = (): Provider[] => (db.prepare("SELECT * FROM providers ORDER BY created_at").all() as any[]).map(toProvider);
export const provider = (pid: string): Provider | null => { const r = db.prepare("SELECT * FROM providers WHERE id = ?").get(pid); return r ? toProvider(r) : null; };
export function providerKey(pid: string): string | null {
  const r = db.prepare("SELECT api_key FROM providers WHERE id = ?").get(pid) as any;
  return r?.api_key ? open(r.api_key, `provider:${pid}`) : null;
}

function providerRules(location: Location, maxLevel: number, ref: string | null): void {
  const pk = packs.current();
  if (location === "outside" && maxLevel > 2) throw new HttpError(400, `A provider ${lc(pk.outText)} can carry at most Level 2 data. Level 3 and 4 data must stay in ${pk.country}.`, "level_too_high");
  if (location === "outside" && maxLevel === 2 && !ref) throw new HttpError(400, `Level 2 data may go ${lc(pk.outText)} only with ${pk.authorisation}. Enter its reference, or choose Level 1.`, "authorisation_needed");
}

export function saveProvider(b: any, existing?: Provider): Provider {
  if (!existing) allowOneMore("providers");
  const name = clean(b.name ?? existing?.name, 60);
  if (name.length < 2) throw new HttpError(400, "Give the provider a name.", "bad_name");
  const location = (b.location ?? existing?.location) as Location;
  if (!["on_premises", "nigeria", "outside"].includes(location)) throw new HttpError(400, "Choose where this provider processes data.", "bad_location");
  const baseUrl = checkUrl(b.baseUrl ?? existing?.baseUrl, "Address", location === "on_premises");
  const maxLevel = level(b.maxLevel ?? existing?.maxLevel, "highest data level");
  const ref = clean(b.authorisationRef ?? existing?.authorisationRef ?? "", 120) || null;
  providerRules(location, maxLevel, ref);
  const enabled = b.enabled === undefined ? existing?.enabled ?? true : !!b.enabled;
  const pid = existing?.id ?? newId("prv");
  const key = typeof b.apiKey === "string" && b.apiKey.trim() ? seal(b.apiKey.trim().slice(0, 500), `provider:${pid}`) : undefined;
  if (existing) {
    db.prepare("UPDATE providers SET name = ?, base_url = ?, location = ?, max_level = ?, authorisation_ref = ?, enabled = ? WHERE id = ?").run(name, baseUrl, location, maxLevel, ref, enabled ? 1 : 0, pid);
    if (key) db.prepare("UPDATE providers SET api_key = ? WHERE id = ?").run(key, pid);
  } else {
    db.prepare("INSERT INTO providers (id, name, base_url, api_key, location, max_level, authorisation_ref, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(pid, name, baseUrl, key ?? null, location, maxLevel, ref, enabled ? 1 : 0, now());
  }
  return provider(pid)!;
}
export const providerHealth = (pid: string, ok: boolean, error = "") =>
  ok ? db.prepare("UPDATE providers SET last_ok_at = ?, last_error = NULL WHERE id = ?").run(now(), pid) : db.prepare("UPDATE providers SET last_error = ? WHERE id = ?").run(error.slice(0, 300), pid);

export interface Model { id: string; alias: string; providerId: string; upstream: string; priority: number }
const toModel = (r: any): Model => ({ id: r.id, alias: r.alias, providerId: r.provider_id, upstream: r.upstream, priority: r.priority });
export const models = (): Model[] => (db.prepare("SELECT * FROM models ORDER BY alias, priority").all() as any[]).map(toModel);
export function addModel(b: any): Model {
  const alias = clean(b.alias, 60);
  if (!/^[A-Za-z0-9._:-]{2,60}$/.test(alias)) throw new HttpError(400, "The model name agents use may contain letters, numbers, dots, dashes and colons.", "bad_alias");
  const p = provider(String(b.providerId ?? ""));
  if (!p) throw new HttpError(400, "Choose a provider.", "bad_provider");
  const upstream = clean(b.upstream || alias, 120);
  const priority = Math.max(1, Math.min(9, Math.floor(Number(b.priority) || 1)));
  if (db.prepare("SELECT 1 FROM models WHERE alias = ? AND provider_id = ?").get(alias, p.id)) throw new HttpError(409, "That model is already on this provider.", "exists");
  const mid = newId("mdl");
  db.prepare("INSERT INTO models (id, alias, provider_id, upstream, priority, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(mid, alias, p.id, upstream, priority, now());
  return toModel(db.prepare("SELECT * FROM models WHERE id = ?").get(mid));
}
export const removeModel = (mid: string) => db.prepare("DELETE FROM models WHERE id = ?").run(mid).changes > 0;

// ---------------- agents ----------------
export type AgentStatus = "active" | "paused" | "revoked";
/** What an agent may do with the Vault: nothing, turn identifiers into tokens, or also turn tokens back. */
export type VaultAccess = "none" | "tokenize" | "detokenize";
export interface Agent { id: string; name: string; ownerId: string; ownerName: string; department: string; purpose: string; level: number; status: AgentStatus; keyHint: string | null; sensitive: "block" | "redact" | "mask"; vault: VaultAccess; models: string[]; dailyLimit: number; createdAt: string; revokedAt: string | null; lastUsedAt: string | null }
const AGENT_SQL = "SELECT a.*, u.name AS owner_name FROM agents a JOIN users u ON u.id = a.owner_id";
const toAgent = (r: any): Agent => ({ id: r.id, name: r.name, ownerId: r.owner_id, ownerName: r.owner_name, department: r.department, purpose: r.purpose, level: r.level, status: r.status, keyHint: r.key_hint, sensitive: r.sensitive === "redact" && r.restore ? "mask" : r.sensitive, vault: (["tokenize", "detokenize"].includes(r.vault) ? r.vault : "none") as VaultAccess, models: JSON.parse(r.models), dailyLimit: r.daily_limit, createdAt: r.created_at, revokedAt: r.revoked_at, lastUsedAt: r.last_used_at });
export const agents = (): Agent[] => (db.prepare(`${AGENT_SQL} ORDER BY a.created_at DESC`).all() as any[]).map(toAgent);
export const agent = (aid: string): Agent | null => { const r = db.prepare(`${AGENT_SQL} WHERE a.id = ?`).get(aid); return r ? toAgent(r) : null; };
export function agentByKey(key: string): Agent | null {
  if (!/^om_agent_[A-Za-z0-9_-]{43}$/.test(key)) return null;
  const r = db.prepare(`${AGENT_SQL} WHERE a.key_hash = ?`).get(sha256(key));
  return r ? toAgent(r) : null;
}

function agentFields(b: any, existing?: Agent) {
  const lv = level(b.level ?? existing?.level);
  if (lv > install.maxLevel) throw new HttpError(400, `This ObeyMe installation runs ${lc(packs.current().outText)}, so its agents can work with Level ${install.maxLevel} data at most. Run ObeyMe in ${packs.current().country} or on your own premises for higher levels.`, "installation_level");
  const name = clean(b.name ?? existing?.name, 60);
  if (name.length < 2) throw new HttpError(400, "Give the agent a name.", "bad_name");
  const owner = db.prepare("SELECT id FROM users WHERE id = ? AND disabled = 0").get(String(b.ownerId ?? existing?.ownerId ?? "")) as any;
  if (!owner) throw new HttpError(400, "Choose the person responsible for this agent.", "bad_owner");
  const want = b.sensitive ?? existing?.sensitive ?? "block";
  const sensitive: Agent["sensitive"] = want === "mask" ? "mask" : want === "redact" ? "redact" : "block";
  const mods = Array.isArray(b.models ?? existing?.models) ? (b.models ?? existing?.models).map((m: unknown) => clean(m, 60)).filter(Boolean).slice(0, 50) : [];
  const dailyLimit = Math.max(1, Math.min(1_000_000, Math.floor(Number(b.dailyLimit ?? existing?.dailyLimit ?? 1000)) || 1000));
  const wantVault = b.vault ?? existing?.vault ?? "none";
  const vault: VaultAccess = wantVault === "detokenize" ? "detokenize" : wantVault === "tokenize" ? "tokenize" : "none";
  return { name, ownerId: owner.id as string, department: clean(b.department ?? existing?.department ?? "", 60), purpose: clean(b.purpose ?? existing?.purpose ?? "", 300), level: lv, sensitive, vault, models: mods, dailyLimit };
}

/** A new agent and its key (shown once). */
export function createAgent(b: any): { agent: Agent; key: string } {
  allowOneMore("agents");
  const f = agentFields(b);
  if (db.prepare("SELECT 1 FROM agents WHERE name = ?").get(f.name)) throw new HttpError(409, "There is already an agent with that name.", "exists");
  const aid = newId("agt"), key = token("om_agent_");
  db.prepare("INSERT INTO agents (id, name, owner_id, department, purpose, level, status, key_hash, key_hint, sensitive, restore, vault, models, daily_limit, created_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(aid, f.name, f.ownerId, f.department, f.purpose, f.level, sha256(key), key.slice(-4), f.sensitive === "block" ? "block" : "redact", f.sensitive === "mask" ? 1 : 0, f.vault, JSON.stringify(f.models), f.dailyLimit, now());
  return { agent: agent(aid)!, key };
}
export function updateAgent(a: Agent, b: any): Agent {
  if (a.status === "revoked") throw new HttpError(409, "A revoked agent cannot be changed. Register a new one.", "revoked");
  const f = agentFields(b, a);
  if (f.name !== a.name && db.prepare("SELECT 1 FROM agents WHERE name = ? AND id <> ?").get(f.name, a.id)) throw new HttpError(409, "There is already an agent with that name.", "exists");
  db.prepare("UPDATE agents SET name = ?, owner_id = ?, department = ?, purpose = ?, level = ?, sensitive = ?, restore = ?, vault = ?, models = ?, daily_limit = ? WHERE id = ?").run(f.name, f.ownerId, f.department, f.purpose, f.level, f.sensitive === "block" ? "block" : "redact", f.sensitive === "mask" ? 1 : 0, f.vault, JSON.stringify(f.models), f.dailyLimit, a.id);
  return agent(a.id)!;
}
/** Pause, resume or revoke. Revoking is permanent: the key is destroyed and its delegations end. */
export function setAgentStatus(a: Agent, status: AgentStatus): Agent {
  if (a.status === "revoked") throw new HttpError(409, "This agent is already revoked.", "revoked");
  tx(() => {
    if (status === "revoked") {
      db.prepare("UPDATE agents SET status = 'revoked', key_hash = NULL, revoked_at = ? WHERE id = ?").run(now(), a.id);
      db.prepare("UPDATE delegations SET revoked_at = ? WHERE (from_agent = ? OR to_agent = ?) AND revoked_at IS NULL").run(now(), a.id, a.id);
      db.prepare("UPDATE actions SET status = 'rejected', reason = 'The agent was revoked.', done_at = ? WHERE agent_id = ? AND status = 'pending'").run(now(), a.id);
    } else db.prepare("UPDATE agents SET status = ? WHERE id = ?").run(status, a.id);
  });
  return agent(a.id)!;
}
export function rekeyAgent(a: Agent): string {
  if (a.status === "revoked") throw new HttpError(409, "A revoked agent cannot get a new key.", "revoked");
  const key = token("om_agent_");
  db.prepare("UPDATE agents SET key_hash = ?, key_hint = ? WHERE id = ?").run(sha256(key), key.slice(-4), a.id);
  return key;
}

// ---------------- tools and grants ----------------
export interface Tool { id: string; name: string; description: string; url: string; money: boolean }
const toTool = (r: any): Tool => ({ id: r.id, name: r.name, description: r.description, url: r.url, money: !!r.money });
export const tools = (): Tool[] => (db.prepare("SELECT * FROM tools ORDER BY name").all() as any[]).map(toTool);
export const toolByName = (n: string): Tool | null => { const r = db.prepare("SELECT * FROM tools WHERE name = ?").get(n); return r ? toTool(r) : null; };
export const tool = (tid: string): Tool | null => { const r = db.prepare("SELECT * FROM tools WHERE id = ?").get(tid); return r ? toTool(r) : null; };
export function toolSecret(tid: string): string { const r = db.prepare("SELECT secret FROM tools WHERE id = ?").get(tid) as any; return open(r.secret, `tool:${tid}`); }

export function createTool(b: any): { tool: Tool; secret: string } {
  allowOneMore("tools");
  const name = clean(b.name, 60).toLowerCase();
  if (!/^[a-z][a-z0-9_.-]{1,59}$/.test(name)) throw new HttpError(400, "A tool name is lower case letters, numbers, dots, dashes or underscores, like send_email or payments.transfer.", "bad_name");
  if (toolByName(name)) throw new HttpError(409, "There is already a tool with that name.", "exists");
  const url = checkUrl(b.url, "Tool address", true);
  const tid = newId("tol"), secret = token("omt_", 32);
  db.prepare("INSERT INTO tools (id, name, description, url, secret, money, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(tid, name, clean(b.description, 300), url, seal(secret, `tool:${tid}`), b.money ? 1 : 0, now());
  return { tool: tool(tid)!, secret };
}
/** The practice payment tool: lets a company try approvals without a real payment system. It never moves money. */
export const PRACTICE_URL = "https://practice.obeyme.invalid/transfer";
export function createPracticeTool(): Tool {
  const existing = toolByName("practice.transfer");
  if (existing) return existing;
  allowOneMore("tools");
  const tid = newId("tol");
  db.prepare("INSERT INTO tools (id, name, description, url, secret, money, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(tid, "practice.transfer",
    "Practice payment tool, built into ObeyMe. It records the request and returns a reference, but never moves money.", PRACTICE_URL, seal(token("omt_", 32), `tool:${tid}`), 1, now());
  return tool(tid)!;
}
export const removeTool = (tid: string) => db.prepare("DELETE FROM tools WHERE id = ?").run(tid).changes > 0;

export type Mode = "allow" | "approve" | "approve2" | "deny";
export interface Grant { toolId: string; tool: string; money: boolean; mode: Mode; autoLimit: number | null; oneLimit: number | null }
export function grants(agentId: string): Grant[] {
  return (db.prepare("SELECT g.*, t.name, t.money FROM grants g JOIN tools t ON t.id = g.tool_id WHERE g.agent_id = ? ORDER BY t.name").all(agentId) as any[])
    .map((r) => ({ toolId: r.tool_id, tool: r.name, money: !!r.money, mode: r.mode, autoLimit: r.auto_limit, oneLimit: r.one_limit }));
}
export function grantFor(agentId: string, toolId: string): Grant | null { return grants(agentId).find((g) => g.toolId === toolId) ?? null; }

export function setGrant(a: Agent, b: any): Grant[] {
  const t = tool(String(b.toolId ?? ""));
  if (!t) throw new HttpError(400, "Choose a tool.", "bad_tool");
  const mode = String(b.mode) as Mode;
  if (!["allow", "approve", "approve2", "deny", "remove"].includes(mode)) throw new HttpError(400, "Choose what the agent may do.", "bad_mode");
  if ((mode as string) === "remove") { db.prepare("DELETE FROM grants WHERE agent_id = ? AND tool_id = ?").run(a.id, t.id); return grants(a.id); }
  let autoLimit: number | null = null, oneLimit: number | null = null;
  if (t.money && mode !== "deny") {
    const num = (v: unknown) => (v === "" || v === null || v === undefined ? null : Math.floor(Number(v)));
    autoLimit = num(b.autoLimit); oneLimit = num(b.oneLimit);
    for (const v of [autoLimit, oneLimit]) if (v !== null && (!Number.isFinite(v) || v < 0)) throw new HttpError(400, `Amounts are whole ${packs.current().currency.name}, 0 or more.`, "bad_amount");
    if (autoLimit !== null && oneLimit !== null && autoLimit > oneLimit) throw new HttpError(400, "The amount an agent may do alone must not be more than the one-approver limit.", "bad_amount");
  }
  db.prepare("INSERT INTO grants (agent_id, tool_id, mode, auto_limit, one_limit) VALUES (?, ?, ?, ?, ?) ON CONFLICT(agent_id, tool_id) DO UPDATE SET mode = excluded.mode, auto_limit = excluded.auto_limit, one_limit = excluded.one_limit")
    .run(a.id, t.id, mode, autoLimit, oneLimit);
  return grants(a.id);
}

export const publicUser = (u: User) => ({ id: u.id, email: u.email, name: u.name, role: u.role, twoStep: u.twoStep, disabled: u.disabled, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt, company: u.company, password: u.password });

/**
 * The model that runs on the same server (the Nigeria installation starts one
 * with Ollama). Set by the operator, so it is trusted: OBEYME_LOCAL_MODEL_URL
 * (e.g. http://ollama:11434/v1) and OBEYME_LOCAL_MODEL (e.g. qwen2.5:1.5b).
 * Added once, as "assistant", when the installation has no providers yet.
 */
export function seedLocalModel(): string | null {
  const url = (process.env.OBEYME_LOCAL_MODEL_URL ?? "").trim().replace(/\/+$/, "");
  const name = (process.env.OBEYME_LOCAL_MODEL ?? "").trim();
  if (!url || !name || !/^https?:\/\/[^\s]+$/.test(url) || name.length > 100) return null;
  if ((db.prepare("SELECT COUNT(*) AS n FROM providers").get() as { n: number }).n > 0) return null;
  const loc: Location = process.env.OBEYME_LOCATION === "on_premises" ? "on_premises" : "nigeria";
  const pid = newId("prv"), mid = newId("mdl");
  db.prepare("INSERT INTO providers (id, name, base_url, api_key, location, max_level, authorisation_ref, enabled, created_at) VALUES (?, ?, ?, NULL, ?, 4, NULL, 1, ?)").run(pid, `Local model (${name})`, url, loc, now());
  db.prepare("INSERT INTO models (id, alias, provider_id, upstream, priority, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(mid, "assistant", pid, name, 1, now());
  return `${name} at ${url}, as "assistant", ${LOCATION_TEXT[loc].toLowerCase()}, up to Level 4`;
}

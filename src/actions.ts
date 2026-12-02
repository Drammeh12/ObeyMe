/**
 * Agent actions: an agent asks to use a tool (send an email, start a transfer).
 * ObeyMe decides, waits for people when the rules say so, then calls the tool
 * itself. The agent never holds the tool's own credentials, so it cannot go
 * around the rules for tools registered here.
 *
 * Calls to a tool are signed: X-ObeyMe-Signature is the HMAC-SHA256 of
 * "<timestamp>.<body>" with the tool's secret, so the tool can refuse anything
 * that did not come through ObeyMe.
 */
import { guardUrl } from "./netguard.ts";
import { createHmac } from "node:crypto";
import { db, now, setting } from "./db.ts";
import { seal, open, id as newId } from "./crypto.ts";
import { HttpError, readCapped } from "./http.ts";
import { agent as getAgent, grantFor, tool as getTool, toolSecret, PRACTICE_URL, type Agent, type Grant, type Tool } from "./registry.ts";
import { decideAction, narrow, within } from "./policy.ts";
import { issue } from "./receipts.ts";
import type { User } from "./auth.ts";
import { scan, levelOf } from "./detect.ts";
import * as install from "./location.ts";
import * as shield from "./shield.ts";

export const APPROVAL_HOURS = 24;
export const MAX_DEPTH = 2;

import * as licence from "./licence.ts";
export const killed = () => setting<{ on: boolean; by?: string; at?: string; reason?: string }>("kill_switch", { on: false });

// ---------------- delegation ----------------
interface DelegationRow { id: string; from_agent: string; to_agent: string; parent_id: string | null; depth: number; purpose: string; grants: string; expires_at: string; revoked_at: string | null }
const delegationRow = (did: string) => db.prepare("SELECT * FROM delegations WHERE id = ?").get(did) as DelegationRow | undefined;

/**
 * What an agent may do with a tool, and on whose authority. Through a
 * delegation, every link in the chain must still be valid, every agent in it
 * active, and the result is the strictest of all of them.
 */
export function effectiveGrant(a: Agent, t: Tool, delegationId?: string | null): { grant: Grant | null; chain: string[]; why?: string } {
  if (!delegationId) return { grant: grantFor(a.id, t.id), chain: [a.name] };
  const d = delegationRow(delegationId);
  if (!d || d.to_agent !== a.id) return { grant: null, chain: [a.name], why: "That delegation is not for this agent." };
  if (d.revoked_at) return { grant: null, chain: [a.name], why: "That delegation was revoked." };
  if (Date.parse(d.expires_at) < Date.now()) return { grant: null, chain: [a.name], why: "That delegation has expired." };
  const from = getAgent(d.from_agent);
  if (!from || from.status !== "active") return { grant: null, chain: [a.name], why: "The agent that delegated this is no longer active." };
  const upstream = effectiveGrant(from, t, d.parent_id);
  if (!upstream.grant) return { grant: null, chain: [...upstream.chain, a.name], why: upstream.why ?? `${from.name} no longer has this tool.` };
  const given = (JSON.parse(d.grants) as any[]).find((g) => g.toolId === t.id);
  if (!given) return { grant: null, chain: [...upstream.chain, a.name], why: "That delegation does not include this tool." };
  return { grant: narrow(upstream.grant, given), chain: [...upstream.chain, a.name] };
}

export function createDelegation(from: Agent, body: any, viaDelegation: string | null): { id: string; expiresAt: string } {
  if (!setting("delegation_on", true)) throw new HttpError(403, "Delegation between agents is switched off.", "delegation_off");
  const to = db.prepare("SELECT id FROM agents WHERE (id = ? OR name = ?) AND status = 'active'").get(String(body.to ?? ""), String(body.to ?? "")) as any;
  if (!to) throw new HttpError(404, "There is no active agent with that name.", "no_agent");
  if (to.id === from.id) throw new HttpError(400, "An agent cannot delegate to itself.", "self");
  const parent = viaDelegation ? delegationRow(viaDelegation) : undefined;
  if (viaDelegation && (!parent || parent.to_agent !== from.id)) throw new HttpError(403, "That delegation is not yours to pass on.", "bad_delegation");
  const depth = (parent?.depth ?? 0) + 1;
  if (depth > MAX_DEPTH) throw new HttpError(403, `Authority can be passed on at most ${MAX_DEPTH} times.`, "too_deep");
  const minutes = Math.floor(Number(body.minutes ?? 60));
  if (!(minutes >= 1 && minutes <= 1440)) throw new HttpError(400, "A delegation lasts 1 to 1440 minutes.", "bad_minutes");
  const purpose = String(body.purpose ?? "").trim().slice(0, 300);
  if (purpose.length < 3) throw new HttpError(400, "Say what the delegation is for.", "no_purpose");
  const list = Array.isArray(body.tools) ? body.tools.slice(0, 20) : [];
  if (!list.length) throw new HttpError(400, "List the tools being delegated.", "no_tools");
  const out: any[] = [];
  for (const x of list) {
    const t = db.prepare("SELECT id FROM tools WHERE name = ?").get(String(x.tool ?? "")) as any;
    const tt = t ? getTool(t.id) : null;
    if (!tt) throw new HttpError(404, `There is no tool called ${String(x.tool ?? "")}.`, "no_tool");
    const mine = effectiveGrant(from, tt, viaDelegation).grant;
    const asked = { mode: ["allow", "approve", "approve2", "deny"].includes(x.mode) ? x.mode : "approve", autoLimit: x.autoLimit ?? mine?.autoLimit ?? null, oneLimit: x.oneLimit ?? mine?.oneLimit ?? null };
    // An agent can never give what it does not have.
    if (!mine || mine.mode === "deny" || !within(mine, asked)) throw new HttpError(403, `${from.name} cannot give more authority over ${tt.name} than it has.`, "exceeds_authority");
    out.push({ toolId: tt.id, tool: tt.name, ...asked });
  }
  const did = newId("dlg"), expiresAt = new Date(Date.now() + minutes * 60_000).toISOString();
  db.prepare("INSERT INTO delegations (id, from_agent, to_agent, parent_id, depth, purpose, grants, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(did, from.id, to.id, parent?.id ?? null, depth, purpose, JSON.stringify(out), now(), expiresAt);
  const target = getAgent(to.id)!;
  issue({ kind: "delegation.created", decision: "RECORD", reason: `${from.name} passed limited authority to ${target.name} for ${minutes} minutes: ${purpose}`, policy: "delegation", agent: { id: from.id, name: from.name, owner: from.ownerName }, detail: { delegation: did, to: target.name, tools: out.map((g) => `${g.tool}:${g.mode}`), depth, expiresAt } });
  return { id: did, expiresAt };
}

export function revokeDelegation(did: string, by: string): boolean {
  const n = db.prepare("UPDATE delegations SET revoked_at = ? WHERE (id = ? OR parent_id = ?) AND revoked_at IS NULL").run(now(), did, did).changes;
  if (n) issue({ kind: "delegation.revoked", decision: "RECORD", reason: `Delegation ${did} revoked by ${by}.`, policy: "delegation", detail: { delegation: did } });
  return n > 0;
}

export const delegations = () => (db.prepare(`SELECT d.*, f.name AS from_name, t.name AS to_name FROM delegations d JOIN agents f ON f.id = d.from_agent JOIN agents t ON t.id = d.to_agent ORDER BY d.created_at DESC LIMIT 200`).all() as any[])
  .map((r) => ({ id: r.id, from: r.from_name, to: r.to_name, depth: r.depth, purpose: r.purpose, tools: JSON.parse(r.grants), createdAt: r.created_at, expiresAt: r.expires_at, revokedAt: r.revoked_at, active: !r.revoked_at && Date.parse(r.expires_at) > Date.now() }));

// ---------------- actions ----------------
export interface ActionView { id: string; agent: string; agentId: string; tool: string; amount: number | null; status: string; needed: number; approvals: { name: string; at: string }[]; reason: string | null; createdAt: string; expiresAt: string; doneAt: string | null; result?: unknown; input?: unknown; delegation: string | null; owner: string }

function view(r: any, withData = false): ActionView {
  const a = getAgent(r.agent_id), t = getTool(r.tool_id);
  const v: ActionView = { id: r.id, agent: a?.name ?? "?", agentId: r.agent_id, owner: a?.ownerName ?? "", tool: t?.name ?? "?", amount: r.amount, status: r.status, needed: r.needed, approvals: JSON.parse(r.approvals), reason: r.reason, createdAt: r.created_at, expiresAt: r.expires_at, doneAt: r.done_at, delegation: r.delegation_id };
  if (withData) {
    v.input = JSON.parse(open(r.input, `action:${r.id}`));
    if (r.result) v.result = JSON.parse(open(r.result, `result:${r.id}`));
  }
  return v;
}

export function expireOld(): void {
  const old = db.prepare("SELECT id FROM actions WHERE status = 'pending' AND expires_at < ?").all(now()) as any[];
  for (const o of old) {
    db.prepare("UPDATE actions SET status = 'expired', reason = 'Nobody approved it in time.', done_at = ? WHERE id = ? AND status = 'pending'").run(now(), o.id);
    issue({ kind: "action.expired", decision: "DENY", reason: "Nobody approved the action within 24 hours.", policy: "approval", action: { id: o.id, tool: "", status: "expired" } });
  }
}

export function actionsList(status?: string): ActionView[] {
  expireOld();
  const rows = status ? db.prepare("SELECT * FROM actions WHERE status = ? ORDER BY created_at DESC LIMIT 200").all(status) : db.prepare("SELECT * FROM actions ORDER BY created_at DESC LIMIT 200").all();
  return (rows as any[]).map((r) => view(r));
}
export function action(aid: string, withData = false): ActionView | null {
  expireOld();
  const r = db.prepare("SELECT * FROM actions WHERE id = ?").get(aid);
  return r ? view(r, withData) : null;
}

async function callTool(t: Tool, payload: Record<string, unknown>): Promise<{ ok: boolean; result: unknown }> {
  if (t.url === PRACTICE_URL) {
    const input = (payload.input ?? {}) as Record<string, unknown>;
    return { ok: true, result: { practice: true, reference: `PRACTICE-${String(payload.action).slice(-8).toUpperCase()}`, amount: payload.amount, to: input.to ?? null,
      message: "Practice only: ObeyMe's practice tool recorded this payment, but no money moved.", approvedBy: payload.approvedBy } };
  }
  const body = JSON.stringify(payload), ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", toolSecret(t.id)).update(`${ts}.${body}`).digest("hex");
  try {
    await guardUrl(t.url, "Tool");
    const r = await fetch(t.url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "ObeyMe", "x-obeyme-timestamp": ts, "x-obeyme-signature": `sha256=${sig}` }, body, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    const text = (await readCapped(r, 1024 * 1024)).slice(0, 20_000);
    let result: unknown = text;
    try { result = JSON.parse(text); } catch { /* plain text */ }
    return { ok: r.ok, result: r.ok ? result : { status: r.status, body: result } };
  } catch (e) {
    return { ok: false, result: { error: `The tool could not be reached: ${(e as Error).message}` } };
  }
}

async function execute(row: any, approvedBy: string[]): Promise<ActionView> {
  const a = getAgent(row.agent_id)!, t = getTool(row.tool_id)!;
  const input = JSON.parse(open(row.input, `action:${row.id}`));
  const { ok, result } = await callTool(t, { action: row.id, tool: t.name, agent: { id: a.id, name: a.name, owner: a.ownerName }, input, amount: row.amount, approvedBy, delegation: row.delegation_id });
  db.prepare("UPDATE actions SET status = ?, result = ?, done_at = ? WHERE id = ?").run(ok ? "executed" : "failed", seal(JSON.stringify(result), `result:${row.id}`), now(), row.id);
  issue({ kind: ok ? "action.executed" : "action.failed", decision: "RECORD", reason: ok ? `${t.name} ran for ${a.name}.` : `${t.name} returned an error for ${a.name}.`, policy: "tool-call", agent: { id: a.id, name: a.name, owner: a.ownerName }, action: { id: row.id, tool: t.name, amount: row.amount, status: ok ? "executed" : "failed" }, detail: { approvedBy } });
  if (!ok) shield.error(`Tool ${t.name} failed`, `/v1/actions/${t.name}`);
  return action(row.id)!;
}

/** An agent asks to use a tool. */
export async function request(a: Agent, body: any, delegationId: string | null, ip: string): Promise<{ status: number; view: ActionView | null; decision: string; why?: string; receipt: string }> {
  const t = db.prepare("SELECT id FROM tools WHERE name = ?").get(String(body.tool ?? "")) as any;
  const tt = t ? getTool(t.id) : null;
  if (!tt) throw new HttpError(404, `There is no tool called ${String(body.tool ?? "")}.`, "no_tool");
  const amount = body.amount === undefined || body.amount === null ? null : Number(body.amount);
  const input = body.input && typeof body.input === "object" ? body.input : {};
  const eff = effectiveGrant(a, tt, delegationId);
  // What the agent sends to the tool passes through this installation too.
  const inputLevel = Math.max(a.level, levelOf(scan(JSON.stringify(input))));
  const here = install.refuses(inputLevel);
  const d = here ? { decision: "DENY" as const, why: here } : eff.why ? { decision: "DENY" as const, why: eff.why } : decideAction(eff.grant, amount);
  const authority = [a.ownerName, ...eff.chain];
  const agentRef = { id: a.id, name: a.name, owner: a.ownerName, department: a.department };
  if (d.decision === "DENY") {
    const r = issue({ kind: "action.request", decision: "DENY", reason: d.why, policy: here ? "installation-location" : "tool-grant", agent: agentRef, authority, action: { id: "", tool: tt.name, amount, status: "denied" }, detail: { delegation: delegationId } });
    shield.denied(ip, `/v1/actions/${tt.name}`);
    return { status: 403, view: null, decision: "DENY", why: d.why, receipt: r.id };
  }
  const aid = newId("act");
  const needed = d.decision === "REQUIRE_APPROVAL" ? d.approvers : 0;
  db.prepare("INSERT INTO actions (id, agent_id, tool_id, delegation_id, input, amount, status, needed, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(aid, a.id, tt.id, delegationId, seal(JSON.stringify(input), `action:${aid}`), amount, needed ? "pending" : "approved", needed, now(), new Date(Date.now() + APPROVAL_HOURS * 3600_000).toISOString());
  const r = issue({ kind: "action.request", decision: needed ? "REQUIRE_APPROVAL" : "ALLOW", reason: needed ? (d as any).why : "Within this agent's authority.", policy: "tool-grant", agent: agentRef, authority, action: { id: aid, tool: tt.name, amount, status: needed ? "pending" : "approved" }, detail: { approversNeeded: needed, delegation: delegationId } });
  if (needed) return { status: 202, view: action(aid), decision: "REQUIRE_APPROVAL", why: (d as any).why, receipt: r.id };
  const done = await execute(db.prepare("SELECT * FROM actions WHERE id = ?").get(aid), []);
  return { status: 200, view: action(aid, true) ?? done, decision: "ALLOW", receipt: r.id };
}

/**
 * A person approves or rejects. Maker-checker: the person responsible for the
 * agent cannot approve its actions, and two approvals must come from two
 * different people. Before running, the rules are checked again, so an action
 * approved after the agent was paused or its permission removed does not run.
 */
export async function decide(aid: string, u: User, approve: boolean, note: string): Promise<ActionView> {
  expireOld();
  const row = db.prepare("SELECT * FROM actions WHERE id = ?").get(aid) as any;
  if (!row) throw new HttpError(404, "No such action.", "not_found");
  if (row.status !== "pending") throw new HttpError(409, `This action is already ${row.status}.`, "not_pending");
  const a = getAgent(row.agent_id)!, t = getTool(row.tool_id)!;
  if (a.ownerId === u.id) throw new HttpError(403, "You are responsible for this agent, so someone else must approve its actions.", "maker_checker");
  const list: { id: string; name: string; at: string }[] = JSON.parse(row.approvals);
  if (list.some((x) => x.id === u.id)) throw new HttpError(409, "You have already approved this action. A second person must approve it.", "already_approved");
  const agentRef = { id: a.id, name: a.name, owner: a.ownerName };
  if (!approve) {
    db.prepare("UPDATE actions SET status = 'rejected', decided_by = ?, reason = ?, done_at = ? WHERE id = ? AND status = 'pending'").run(u.id, note || "Rejected.", now(), aid);
    issue({ kind: "action.rejected", decision: "DENY", reason: `${u.name} rejected it${note ? `: ${note}` : "."}`, policy: "approval", actor: { id: u.id, email: u.email }, agent: agentRef, action: { id: aid, tool: t.name, amount: row.amount, status: "rejected" } });
    return action(aid)!;
  }
  list.push({ id: u.id, name: u.name, at: now() });
  const complete = list.length >= row.needed;
  const changed = db.prepare("UPDATE actions SET approvals = ?, status = ? WHERE id = ? AND status = 'pending' AND approvals = ?").run(JSON.stringify(list), complete ? "approved" : "pending", aid, row.approvals).changes;
  if (!changed) throw new HttpError(409, "Someone else decided at the same moment. Refresh and look again.", "race");
  issue({ kind: "action.approved", decision: complete ? "ALLOW" : "REQUIRE_APPROVAL", reason: complete ? `Approved by ${list.map((x) => x.name).join(" and ")}.` : `${u.name} approved; one more person must approve.`, policy: "approval", actor: { id: u.id, email: u.email }, agent: agentRef, action: { id: aid, tool: t.name, amount: row.amount, status: complete ? "approved" : "pending" } });
  if (!complete) return action(aid)!;
  // Check again just before running.
  const again = getAgent(a.id);
  const k = killed();
  const eff = again ? effectiveGrant(again, t, row.delegation_id) : { grant: null, why: "The agent no longer exists." } as any;
  const lic = licence.suspended().on;
  const stillOk = again && again.status === "active" && !k.on && !lic && !eff.why && eff.grant && eff.grant.mode !== "deny";
  if (!stillOk) {
    const why = k.on ? "AI activity is stopped (kill switch)." : lic ? "The ObeyMe licence is suspended." : again?.status !== "active" ? `The agent is ${again?.status ?? "gone"}.` : eff.why ?? "The agent no longer has this tool.";
    db.prepare("UPDATE actions SET status = 'rejected', reason = ?, done_at = ? WHERE id = ?").run(`Not run: ${why}`, now(), aid);
    issue({ kind: "action.blocked", decision: "DENY", reason: `Approved, but not run: ${why}`, policy: "recheck", agent: agentRef, action: { id: aid, tool: t.name, amount: row.amount, status: "rejected" } });
    return action(aid)!;
  }
  return execute(db.prepare("SELECT * FROM actions WHERE id = ?").get(aid), list.map((x) => x.name));
}


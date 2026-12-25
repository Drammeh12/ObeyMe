/**
 * The decisions, as pure functions (no database, no network), so they are easy
 * to test and to explain to an auditor.
 *
 * AI requests
 *   The request's level is the higher of the agent's level and what the content
 *   shows (a BVN or account number makes it Level 3). A provider may receive it
 *   only if the provider's highest level is at least that. If the agent is set
 *   to hide identifiers, a lower-level provider may receive a copy with the
 *   identifiers hidden. Fallback follows the same rules: when every allowed
 *   provider fails, the request fails. It is never sent somewhere it is not
 *   allowed to go.
 *
 * Agent actions
 *   allow     the agent may act alone (for money: up to its own limit)
 *   approve   one person must approve
 *   approve2  two different people must approve
 *   deny      never
 *   For money, amounts above the agent's own limit need one approver, and
 *   above the one-approver limit, two.
 *
 * Delegation can only narrow: the result is always the stricter of the two.
 */
import * as packs from "./packs.ts";
import type { Grant, Mode, Provider, Model, Agent } from "./registry.ts";

export interface Attempt { model: Model; provider: Provider; redact: boolean; level: number }
export interface RoutePlan { attempts: Attempt[]; refused: { provider: string; why: string }[]; level: number; detected: number }

export function plan(a: Agent, alias: string, detected: number, ms: Model[], ps: Provider[]): RoutePlan {
  const level = Math.max(a.level, detected);
  const refused: RoutePlan["refused"] = [];
  const attempts: Attempt[] = [];
  const byId = new Map(ps.map((p) => [p.id, p]));
  for (const m of ms.filter((x) => x.alias === alias).sort((x, y) => x.priority - y.priority)) {
    const p = byId.get(m.providerId);
    if (!p || !p.enabled) continue;
    if (p.maxLevel >= level) attempts.push({ model: m, provider: p, redact: false, level });
    else if ((a.sensitive === "redact" || a.sensitive === "mask") && detected > a.level && p.maxLevel >= a.level) attempts.push({ model: m, provider: p, redact: true, level: a.level });
    else refused.push({ provider: p.name, why: `${p.name} may receive data up to Level ${p.maxLevel}; this request is Level ${level}.` });
  }
  return { attempts, refused, level, detected };
}

export const allowedModel = (a: Agent, alias: string) => !a.models.length || a.models.includes(alias);

const RANK: Record<Mode, number> = { allow: 0, approve: 1, approve2: 2, deny: 3 };
const minLimit = (x: number | null, y: number | null) => (x === null ? y : y === null ? x : Math.min(x, y));

/** The stricter of two grants for the same tool. */
export function narrow(a: Grant, b: Pick<Grant, "mode" | "autoLimit" | "oneLimit">): Grant {
  return { ...a, mode: RANK[a.mode] >= RANK[b.mode] ? a.mode : b.mode, autoLimit: minLimit(a.autoLimit, b.autoLimit), oneLimit: minLimit(a.oneLimit, b.oneLimit) };
}
/** Whether b gives nothing that a does not. */
export function within(a: Grant, b: Pick<Grant, "mode" | "autoLimit" | "oneLimit">): boolean {
  if (RANK[b.mode] < RANK[a.mode]) return false;
  const le = (x: number | null, y: number | null) => y === null || (x !== null && x <= y);
  return le(b.autoLimit, a.autoLimit) && le(b.oneLimit, a.oneLimit);
}

export type ActionDecision = { decision: "ALLOW" } | { decision: "REQUIRE_APPROVAL"; approvers: 1 | 2; why: string } | { decision: "DENY"; why: string };

export function decideAction(g: Grant | null, amount: number | null): ActionDecision {
  if (!g) return { decision: "DENY", why: "This agent has not been given this tool." };
  if (g.mode === "deny") return { decision: "DENY", why: "This agent is not allowed to use this tool." };
  let need = g.mode === "approve2" ? 2 : g.mode === "approve" ? 1 : 0;
  let why = need === 2 ? "This tool needs two people to approve." : need === 1 ? "This tool needs a person to approve." : "";
  if (g.money) {
    if (amount === null || !Number.isFinite(amount) || amount < 0) return { decision: "DENY", why: `This tool moves money, so the request must give the amount in ${packs.current().currency.name}.` };
    if (g.oneLimit !== null && amount > g.oneLimit && need < 2) { need = 2; why = `${packs.money(amount)} is above the ${packs.money(g.oneLimit)} one-approver limit, so two people must approve.`; }
    else if (g.autoLimit !== null && amount > g.autoLimit && need < 1) { need = 1; why = `${packs.money(amount)} is above the ${packs.money(g.autoLimit)} this agent may do alone, so a person must approve.`; }
  }
  return need ? { decision: "REQUIRE_APPROVAL", approvers: need as 1 | 2, why } : { decision: "ALLOW" };
}

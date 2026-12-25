/**
 * The Sovereign AI Readiness Check.
 *
 * Two parts:
 *  1. A review of this installation: where it runs, where data can go, which
 *     agents can do what, keys, backups and the record. Each finding says what
 *     was seen, why it matters (with the rule it relates to) and how to fix it.
 *  2. A look at the organisation's own network logs (proxy or DNS exports,
 *     pasted or uploaded by an administrator) for AI services used without
 *     going through ObeyMe. Only the counts are kept; the log itself is never
 *     stored.
 *
 * It points to the rules of the chosen country pack (packs.ts): for Nigeria,
 * NITDA's National Digital Cloud Policy 2026, the CBN's rule on payment data
 * and the Nigeria Data Protection Act 2023. It is
 * a technical review to prepare for an assessment, not a legal opinion or a
 * certificate.
 */
import { db, now, setting, setSetting } from "./db.ts";
import { masterFromEnv } from "./crypto.ts";
import { verifyChain } from "./receipts.ts";
import * as reg from "./registry.ts";
import * as install from "./location.ts";
import * as shield from "./shield.ts";
import * as backup from "./backup.ts";
import { users } from "./auth.ts";
import * as packs from "./packs.ts";
const lc = packs.lc;

export type Severity = "high" | "medium" | "low" | "good";
export interface Finding { id: string; severity: Severity; title: string; seen: string; why: string; fix: string; rule?: string }

// The rules each finding points to, from the chosen country pack.
const rules = () => { const p = packs.current(); return { NITDA: p.rules.cloud, CBN: p.rules.payments, NDPA: p.rules.privacy, P: p }; };

export function review(): Finding[] {
  const out: Finding[] = [];
  const add = (f: Finding) => out.push(f);
  const { NITDA, CBN, NDPA, P } = rules();
  const ps = reg.providers().filter((p) => p.enabled);
  const ags = reg.agents().filter((a) => a.status !== "revoked");
  const people = users().filter((u) => !u.disabled);

  // Where this installation runs.
  const f = install.facts();
  if (f.demo) add({ id: "demo", severity: "medium", title: "This is a demonstration installation", seen: "OBEYME_DEMO is on: every level is allowed whatever the location.", why: "A demonstration is for made-up data only.", fix: `Use stand-in data here. For real data, run ObeyMe without OBEYME_DEMO, in ${P.country} or on your own premises.` });
  if (f.location === "unknown") add({ id: "location-unknown", severity: "medium", title: "Nobody has said where ObeyMe itself runs", seen: "OBEYME_LOCATION is not set.", why: "Every prompt passes through this server, so where it runs decides which data levels it may carry.", fix: "Set OBEYME_LOCATION to on_premises, nigeria or outside, and OBEYME_PLACE to the data centre's name.", rule: NITDA });
  else if (f.location === "outside") add({ id: "location-outside", severity: ags.length ? "high" : "medium", title: `ObeyMe runs ${lc(P.outText)}`, seen: `${f.place || P.outText}: it may carry Level ${f.maxLevel} data at most.`, why: `Level 3 data must be stored in ${P.country} and Level 4 hosted and processed there; ObeyMe refuses higher levels here.`, fix: `Move ObeyMe to a server in ${P.country} or on your premises before using it for personal, financial or government data.`, rule: NITDA });
  else add({ id: "location-ok", severity: "good", title: f.location === "on_premises" ? "ObeyMe runs on your own premises" : `ObeyMe runs in ${P.country}`, seen: `${f.text}${f.place ? `: ${f.place}` : ""}.`, why: "Data passing through it stays in the country.", fix: "Nothing to do." });

  // Where data can go.
  const outside = ps.filter((p) => p.location === "outside");
  if (outside.some((p) => p.maxLevel === 2)) add({ id: "level2-abroad", severity: "low", title: "Some Level 2 data may go abroad", seen: outside.filter((p) => p.maxLevel === 2).map((p) => `${p.name} (reference ${p.authorisationRef})`).join(", "), why: `Allowed with ${P.authorisation}; keep it on file and check it has not lapsed.`, fix: "Review the authorisation each year; lower the provider to Level 1 if it ends.", rule: NITDA });
  const highAgents = ags.filter((a) => a.level >= 3);
  for (const a of highAgents) {
    if (!ps.some((p) => p.maxLevel >= a.level)) add({ id: `no-route-${a.id}`, severity: "medium", title: `${a.name} has nowhere it may send its data`, seen: `It works at Level ${a.level}, and no enabled provider may receive Level ${a.level}.`, why: "Every request it makes will be refused.", fix: `Add a model on your own premises or in ${P.dataCentre} at that level, or lower the agent's level if its data allows.` });
  }
  if (!ps.length) add({ id: "no-providers", severity: "medium", title: "No AI providers yet", seen: "Nothing is registered.", why: "Agents cannot use AI until a provider is added.", fix: "Add a model on your own servers (for example Ollama or vLLM) and any approved providers." });
  else if (!ps.some((p) => p.location !== "outside")) add({ id: "no-local", severity: "medium", title: `No AI model runs in ${P.country}`, seen: `Every provider is ${lc(P.outText)}.`, why: `Requests with ${P.identifiers} will always be refused or hidden.`, fix: `Run a model on your own premises or in ${P.dataCentre} for sensitive work.`, rule: NITDA });

  // What ObeyMe cannot read.
  if (setting<string>("unreadable", "level3") === "agent") add({ id: "unreadable", severity: "medium", title: "Pictures and scanned files follow the agent's level", seen: "Settings: what ObeyMe cannot read is treated at the agent's own level, not Level 3.", why: `ObeyMe cannot check a picture or scanned file for ${P.identifiers}, so with this choice one can go to a provider abroad.`, fix: "In Settings, treat pictures and scanned files as Level 3, unless the agents that use them only ever see open data.", rule: `${NITDA}; ${NDPA}` });

  // What agents may do.
  for (const a of ags) {
    for (const g of reg.grants(a.id)) {
      if (g.money && g.mode === "allow" && g.autoLimit === null) add({ id: `unlimited-${a.id}-${g.toolId}`, severity: "high", title: `${a.name} may move any amount alone with ${g.tool}`, seen: `Allowed alone, with no limit in ${P.currency.name}.`, why: "One agent, or someone who steals its key, could move money with nobody approving.", fix: `Set how much ${a.name} may move alone, and a one-approver limit above which two people must approve.`, rule: CBN });
    }
    if (!people.some((u) => u.id === a.ownerId)) add({ id: `orphan-${a.id}`, severity: "high", title: `Nobody is responsible for ${a.name}`, seen: "Its responsible person no longer has access.", why: "Every agent needs a person who answers for it.", fix: "Give it a new responsible person, or revoke it." });
    if (a.status === "active" && (!a.lastUsedAt || Date.now() - Date.parse(a.lastUsedAt) > 30 * 86_400_000) && Date.now() - Date.parse(a.createdAt) > 30 * 86_400_000) add({ id: `idle-${a.id}`, severity: "low", title: `${a.name} has not been used for 30 days`, seen: "Its key still works.", why: "Keys nobody uses are keys nobody watches.", fix: "Pause or revoke it until it is needed." });
  }

  // People and keys.
  const noTwoStep = people.filter((u) => !u.twoStep);
  if (noTwoStep.length) add({ id: "two-step", severity: "medium", title: "Some people have not finished setting up two-step login", seen: noTwoStep.map((u) => u.email).join(", "), why: "They can do nothing until they do, but their passwords are set.", fix: "Ask them to sign in and finish, or remove their access." });
  if (!masterFromEnv()) add({ id: "master-key", severity: "medium", title: "The master key is a file next to the data", seen: "OBEYME_DATA_KEY is not set.", why: "Someone who copies the data directory gets the key too.", fix: "Set OBEYME_DATA_KEY from your secrets store and keep a copy offline.", rule: NDPA });
  const owners = people.filter((u) => u.role === "owner");
  if (owners.length < 2) add({ id: "one-owner", severity: "low", title: "Only one owner", seen: `${owners.length} owner.`, why: "If that person is away, nobody can change owners or recover.", fix: "Make a second trusted person an owner." });

  // The record and recovery.
  const chain = verifyChain();
  add(chain.ok ? { id: "receipts", severity: "good", title: "Every receipt is intact and signed", seen: `${chain.count} receipts checked.`, why: "The record can be handed to an auditor.", fix: "Export it regularly and keep the public key apart." } : { id: "receipts", severity: "high", title: "The record has been changed", seen: chain.problem ?? "", why: "Receipts are the evidence of what happened.", fix: "Keep the server as it is, export what remains, and investigate.", rule: NDPA });
  const newest = backup.list()[0];
  if (!newest || Date.now() - Date.parse(newest.at) > 48 * 3600_000) add({ id: "backup", severity: "medium", title: "No recent backup", seen: newest ? `The newest is from ${newest.at.slice(0, 10)}.` : "There is no backup yet.", why: "Without one, a failed disk loses agents, permissions and the record.", fix: "Make one now in Settings, and keep downloaded copies somewhere else." });
  if (!shield.connected()) add({ id: "shield", severity: "low", title: "Not watched by Lucent Shield", seen: "LUCENT_SHIELD_URL is not set.", why: "Key guessing and agents probing beyond their authority would only show here, not in your security team's tool.", fix: "Connect it to Lucent Shield with an app key." });
  else add({ id: "shield", severity: "good", title: "Watched by Lucent Shield", seen: `Security events go to ${shield.target()}.`, why: "Key guessing and refused actions become incidents for your security team.", fix: "Nothing to do." });
  const order: Record<Severity, number> = { high: 0, medium: 1, low: 2, good: 3 };
  return out.sort((a, b) => order[a.severity] - order[b.severity]);
}

// ---------- AI used around ObeyMe ----------
const SERVICES: [string, RegExp][] = [
  ["OpenAI and ChatGPT", /(?:^|[.\s/])(?:api\.)?(?:openai\.com|chatgpt\.com|chat\.openai\.com|oaiusercontent\.com)\b/i],
  ["Anthropic and Claude", /(?:^|[.\s/])(?:api\.)?(?:anthropic\.com|claude\.ai)\b/i],
  ["Google Gemini", /(?:gemini\.google\.com|generativelanguage\.googleapis\.com|aistudio\.google\.com|bard\.google\.com)/i],
  ["Microsoft Copilot", /(?:copilot\.microsoft\.com|copilot\.cloud\.microsoft|bing\.com\/chat)/i],
  ["DeepSeek", /(?:^|[.\s/])(?:api\.|chat\.)?deepseek\.com\b/i],
  ["Meta AI", /(?:^|[.\s/])meta\.ai\b/i],
  ["xAI and Grok", /(?:^|[.\s/])(?:api\.)?(?:x\.ai|grok\.com)\b/i],
  ["Mistral", /(?:^|[.\s/])(?:api\.|chat\.)?mistral\.ai\b/i],
  ["Perplexity", /(?:^|[.\s/])(?:api\.)?perplexity\.ai\b/i],
  ["Hugging Face", /(?:^|[.\s/])(?:api-inference\.)?huggingface\.co\b/i],
  ["Poe", /(?:^|[.\s/])poe\.com\b/i],
  ["Character.AI", /(?:^|[.\s/])character\.ai\b/i],
  ["Groq", /(?:^|[.\s/])(?:api\.|console\.)?groq\.com\b/i],
  ["OpenRouter", /(?:^|[.\s/])openrouter\.ai\b/i],
  ["Together AI", /(?:^|[.\s/])(?:api\.)?together\.(?:ai|xyz)\b/i],
  ["Fireworks AI", /(?:^|[.\s/])(?:api\.)?fireworks\.ai\b/i],
  ["Cohere", /(?:^|[.\s/])(?:api\.|dashboard\.)?cohere\.(?:com|ai)\b/i],
  ["Replicate", /(?:^|[.\s/])(?:api\.)?replicate\.com\b/i],
  ["DeepInfra", /(?:^|[.\s/])(?:api\.)?deepinfra\.com\b/i],
  ["Qwen and Alibaba Model Studio", /(?:dashscope(?:-intl)?\.aliyuncs\.com|chat\.qwen\.ai|qwenlm\.ai)/i],
];
const IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;

export interface Usage { service: string; requests: number; sources: number; top: { source: string; requests: number }[] }

/** Counts AI services in a proxy or DNS log. The text itself is not kept. */
export function scanLog(text: string): { lines: number; matched: number; services: Usage[] } {
  const per = new Map<string, Map<string, number>>();
  let lines = 0, matched = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    lines++;
    const hit = SERVICES.find(([, re]) => re.test(line));
    if (!hit) continue;
    matched++;
    const src = line.match(IP)?.[0] ?? "unknown address";
    const m = per.get(hit[0]) ?? new Map<string, number>();
    m.set(src, (m.get(src) ?? 0) + 1);
    per.set(hit[0], m);
  }
  const services = [...per].map(([service, m]) => ({
    service, requests: [...m.values()].reduce((x, y) => x + y, 0), sources: m.size,
    top: [...m].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([source, requests]) => ({ source, requests })),
  })).sort((x, y) => y.requests - x.requests);
  return { lines, matched, services };
}

export function saveScan(result: ReturnType<typeof scanLog>, by: string) {
  setSetting("readiness_scan", { ...result, at: now(), by });
}
export const lastScan = () => setting<(ReturnType<typeof scanLog> & { at: string; by: string }) | null>("readiness_scan", null);

export function report() {
  const findings = review();
  const scan = lastScan();
  const { NITDA, NDPA, P } = rules();
  if (scan && scan.services.length) findings.unshift({ id: "shadow-ai", severity: "high", title: "AI is being used without going through ObeyMe", seen: scan.services.map((s) => `${s.service}: ${s.requests} requests from ${s.sources} ${s.sources === 1 ? "address" : "addresses"}`).join("; "), why: `Whatever staff send to these services leaves the organisation with no data-level check and no record, and may leave ${P.country}.`, fix: "Block these services at the firewall or proxy, give staff approved access through ObeyMe, and check again.", rule: `${NITDA}; ${NDPA}` });
  return {
    at: now(), installation: install.facts(), version: undefined as string | undefined,
    counts: { high: findings.filter((f) => f.severity === "high").length, medium: findings.filter((f) => f.severity === "medium").length, low: findings.filter((f) => f.severity === "low").length, good: findings.filter((f) => f.severity === "good").length },
    findings, scan,
    agents: (db.prepare("SELECT level, COUNT(*) AS n FROM agents WHERE status <> 'revoked' GROUP BY level").all() as any[]).map((r) => ({ level: r.level, agents: r.n })),
    note: "A technical review to prepare for an assessment against the rules named. It is not a legal opinion, an audit or a certificate.",
  };
}

/**
 * The Data Residency Report: evidence, for one period, of where AI data went.
 *
 * Banks and agencies face two deadlines on 1 January 2027: the CBN's rule that payment data generated
 * in Nigeria stays in Nigeria, and NITDA's National Cloud Computing Guideline. ObeyMe already enforces
 * the data levels on every request. This report turns its signed receipts into the evidence a
 * compliance officer hands to an examiner or auditor:
 *
 *   - every AI request in the period, by data level and by where it was processed
 *   - the headline check: did any Level 3 or Level 4 request leave Nigeria? (each one is listed)
 *   - Level 2 requests sent abroad, with the NITDA authorisation each provider holds
 *   - identifiers masked or hidden before a request went abroad, and requests refused under the rules
 *   - the Vault: identifiers kept in Nigeria as tokens, data sent to outside services, tokens turned back
 *   - agent actions and every use of the kill switch
 *   - whether the receipt chain is intact, and which receipts the period covers
 *
 * Everything is worked out from the receipts, so anyone can recompute it from an export with the
 * offline verifier. When someone signs the report, its summary and hash are written into a receipt of
 * its own. It is evidence of what ObeyMe saw and decided, not a legal opinion or a certificate.
 */
import { db, now } from "./db.ts";
import { sha256, receiptKeyId } from "./crypto.ts";
import { canonical, verifyChain, issue } from "./receipts.ts";
import { LABEL } from "./detect.ts";
import * as reg from "./registry.ts";
import * as install from "./location.ts";
import * as packs from "./packs.ts";
const lc = packs.lc;

// Places are fixed keys; the browser shows them in the words of the chosen country pack.
export const PLACES = ["On your own premises", "In the country", "Outside the country", "Not sent"] as const;
type Place = (typeof PLACES)[number];
const OUTSIDE: Place = "Outside the country";
// Receipts record the place in the words that applied when they were written ("In Nigeria",
// "In your country"). Each is read back to its fixed key, whichever pack is chosen now.
const IN_WORDS = new Set(Object.values(packs.PACKS).map((p) => p.inText));
const OUT_WORDS = new Set(Object.values(packs.PACKS).map((p) => p.outText));
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 366;

export interface Breach { receipt: string; at: string; agent: string | null; level: number; provider: string }

/** The period: from and to are whole days (UTC), both included. The default is the last 30 days. */
export function period(from?: string | null, to?: string | null): { from: string; to: string } {
  const today = now().slice(0, 10);
  const t = to && DAY.test(to) ? to : today;
  const f = from && DAY.test(from) ? from : new Date(Date.parse(`${t}T00:00:00Z`) - 29 * 864e5).toISOString().slice(0, 10);
  if (f > t) throw Object.assign(new Error("The start date is after the end date."), { code: "bad_period" });
  if ((Date.parse(`${t}T00:00:00Z`) - Date.parse(`${f}T00:00:00Z`)) / 864e5 >= MAX_DAYS) throw Object.assign(new Error("Choose a period of one year or less."), { code: "bad_period" });
  return { from: f, to: t };
}

const placeOf = (b: any): Place => {
  if (b.decision === "DENY") return "Not sent";
  const l = b.route?.location;
  if (l === "On your own premises") return l;
  if (IN_WORDS.has(l)) return "In the country";
  if (OUT_WORDS.has(l)) return OUTSIDE;
  return "Not sent";
};

export function report(fromDay?: string | null, toDay?: string | null) {
  const p = period(fromDay, toDay);
  const start = `${p.from}T00:00:00.000Z`;
  const end = new Date(Date.parse(`${p.to}T00:00:00Z`) + 864e5).toISOString();
  const rows = db.prepare("SELECT seq, id, body FROM receipts WHERE at >= ? AND at < ? ORDER BY seq").all(start, end) as { seq: number; id: string; body: string }[];

  // AI requests: level (1 to 4) by place.
  const grid: Record<number, Record<Place, number>> = {};
  for (const l of [1, 2, 3, 4]) grid[l] = Object.fromEntries(PLACES.map((x) => [x, 0])) as Record<Place, number>;
  const ai = { total: 0, sent: 0, refused: 0, refusedForRules: 0, masked: 0, embeddings: 0 };
  const breaches: Breach[] = [];
  const level2Abroad: Record<string, number> = {};
  const maskedTypes: Record<string, number> = {};
  const vault = { tokenized: 0, identifiersTokenized: 0, forwarded: 0, forwardedTo: {} as Record<string, number>, detokenized: 0, refused: 0 };
  const actions = { requested: 0, approved: 0, rejected: 0, blocked: 0, expired: 0 };
  const kill: { at: string; on: boolean; reason: string }[] = [];
  const installSeen = new Set<string>();
  let demo = false;

  for (const r of rows) {
    const b = JSON.parse(r.body);
    if (b.installation?.location) installSeen.add(b.installation.location);
    if (b.installation?.demo) demo = true;
    const k: string = b.kind;
    if (k === "ai.request" || k === "ai.embeddings") {
      ai.total++;
      if (k === "ai.embeddings") ai.embeddings++;
      const lvl = Math.min(4, Math.max(1, Number(b.level?.effective ?? b.level?.detected ?? b.level?.declared ?? 1) || 1));
      const place = placeOf(b);
      grid[lvl][place]++;
      if (place === "Not sent") {
        ai.refused++;
        if (["installation-location", "data-level-routing", "fail-closed", "model-registry"].includes(b.policy)) ai.refusedForRules++;
        continue;
      }
      ai.sent++;
      if (b.redacted || b.decision === "RESTRICT") {
        ai.masked++;
        for (const s of b.sensitive ?? []) maskedTypes[s.type] = (maskedTypes[s.type] ?? 0) + (s.count ?? 1);
      }
      if (place === OUTSIDE && lvl >= 3) breaches.push({ receipt: r.id, at: b.at, agent: b.agent?.name ?? null, level: lvl, provider: b.route?.provider ?? "" });
      if (place === OUTSIDE && lvl === 2) level2Abroad[b.route?.provider ?? ""] = (level2Abroad[b.route?.provider ?? ""] ?? 0) + 1;
    } else if (k === "vault.tokenize") {
      vault.tokenized++;
      vault.identifiersTokenized += (b.sensitive ?? []).reduce((n: number, s: any) => n + (s.count ?? 0), 0);
    } else if (k === "vault.forward") {
      vault.forwarded++;
      vault.identifiersTokenized += (b.sensitive ?? []).reduce((n: number, s: any) => n + (s.count ?? 0), 0);
      const to = `${b.route?.provider ?? "?"} (${b.route?.location ?? "?"})`;
      vault.forwardedTo[to] = (vault.forwardedTo[to] ?? 0) + 1;
    } else if (k === "vault.detokenize") vault.detokenized++;
    else if (k === "vault.refused") vault.refused++;
    else if (k === "action.request") actions.requested++;
    else if (k === "action.approved") actions.approved++;
    else if (k === "action.rejected") actions.rejected++;
    else if (k === "action.blocked") actions.blocked++;
    else if (k === "action.expired") actions.expired++;
    else if (k === "kill.on" || k === "kill.off") kill.push({ at: b.at, on: k === "kill.on", reason: b.reason });
  }

  const refs = new Map(reg.providers().map((x) => [x.name, x.authorisationRef]));
  const abroad2 = Object.entries(level2Abroad).map(([provider, requests]) => ({ provider, requests, authorisationRef: refs.get(provider) ?? null }));
  const chain = verifyChain();
  const f = install.facts();
  const pk = packs.current();
  const num = (n: number) => n.toLocaleString(pk.currency.locale);
  const ok = breaches.length === 0 && chain.ok && !demo;
  const statement = demo
    ? "This installation is in demonstration mode, where every level is allowed. These figures are for made-up data and are not evidence."
    : !chain.ok ? `The receipt record is not intact (${chain.problem}). Until that is explained, these figures cannot be relied on.`
      : breaches.length ? `${breaches.length} Level 3 or 4 request${breaches.length === 1 ? " was" : "s were"} processed ${lc(pk.outText)} in this period. Each one is listed below with its receipt.`
        : ai.total === 0 ? "No AI requests went through ObeyMe in this period."
          : `No Level 3 or Level 4 data was processed ${lc(pk.outText)} in this period. ${num(ai.sent)} AI request${ai.sent === 1 ? " was" : "s were"} sent and ${num(ai.refused)} refused, each with a signed receipt.`;

  const summary = {
    period: p,
    installation: { location: f.location, text: f.text, place: f.place || null, locationsSeen: [...installSeen].sort() },
    rulesPack: pk.id,
    ok, statement,
    ai: { ...ai, byLevel: grid },
    breaches,
    level2Abroad: abroad2,
    masked: Object.entries(maskedTypes).map(([type, count]) => ({ type, label: LABEL[type as keyof typeof LABEL] ?? type, count })).sort((a, b) => b.count - a.count),
    vault,
    actions,
    kill,
    receipts: { count: rows.length, firstSeq: rows[0]?.seq ?? null, lastSeq: rows.at(-1)?.seq ?? null, chainOk: chain.ok, chainProblem: chain.problem ?? null, keyId: receiptKeyId() },
  };
  const hash = sha256(canonical(summary));
  return {
    ...summary, hash, at: now(),
    rules: pk.residencyRules,
    note: "Worked out from ObeyMe's signed receipts for this period. It shows what ObeyMe saw and decided; AI used without going through ObeyMe is not in it (the Readiness Check can find that in network logs). It is evidence to support a review, not a legal opinion or a certificate.",
  };
}

/** Sign the report: its summary and hash go into a receipt, so the copy handed over can be checked later. */
export function sign(fromDay: string | null | undefined, toDay: string | null | undefined, who: { id: string; email: string; name: string }) {
  const r = report(fromDay, toDay);
  const rc = issue({
    kind: "report.residency", decision: "RECORD", policy: "data-residency",
    reason: `${who.name} signed the Data Residency Report for ${r.period.from} to ${r.period.to}: ${r.statement}`,
    actor: { id: who.id, email: who.email },
    detail: { period: r.period, reportHash: r.hash, ok: r.ok, aiRequests: r.ai.total, sent: r.ai.sent, refused: r.ai.refused, breaches: r.breaches.length, receipts: r.receipts },
  });
  return { ...r, signed: { receipt: rc.id, seq: rc.seq, by: who.name } };
}

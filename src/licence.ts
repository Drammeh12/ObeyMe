/**
 * The optional link to the Bash Lucent Console, where Bash Lucent manages licences.
 *
 * Off unless OBEYME_LICENCE_URL and OBEYME_LICENCE_KEY are both set. Then, once an
 * hour, ObeyMe sends basic facts about itself and nothing else:
 *   the company name, the ObeyMe version, where it runs, whether it is a demo,
 *   the number of people and active agents, and today's count of AI requests.
 * Never prompts, answers, receipts, keys, names of people or any customer data.
 *
 * The console answers with the licence status. If a licence is suspended, from the
 * time the console gives (after a warning period), AI requests and agent actions
 * are refused. People can still sign in and read everything, including every
 * receipt: an organisation is never locked out of its own records. If the console
 * cannot be reached, nothing changes.
 */
import { db, rootSetting, setRootSetting, now, HOSTED, forEachSpace, companyCount } from "./db.ts";
import { VERSION } from "./version.ts";
import { facts as installFacts } from "./location.ts";
import { org } from "./auth.ts";

const url = (process.env.OBEYME_LICENCE_URL ?? "").trim().replace(/\/+$/, "");
const key = (process.env.OBEYME_LICENCE_KEY ?? "").trim();
export const enabled = () => !!(url && key);
export const target = () => (enabled() ? url : null);

export interface Licence { status: "active" | "suspended"; reason: string | null; effectiveAt: string | null; checkedAt: string; message: string | null }
export const state = (): Licence | null => (enabled() ? rootSetting<Licence | null>("licence", null) : null);

/** Whether AI is refused right now because the licence is suspended. */
export function suspended(): { on: boolean; reason: string | null } {
  const s = state();
  if (!s || s.status !== "suspended") return { on: false, reason: null };
  if (s.effectiveAt && Date.parse(s.effectiveAt) > Date.now()) return { on: false, reason: s.reason };
  return { on: true, reason: s.reason };
}

/** Exactly what is sent: counts and settings, no content. */
export function facts() {
  const f = installFacts();
  const day = new Date().toISOString().slice(0, 10);
  // Hosted: the totals across every company account, and how many there are.
  let people = 0, activeAgents = 0, requestsToday = 0;
  forEachSpace(() => {
    people += (db.prepare("SELECT COUNT(*) AS n FROM users WHERE disabled = 0").get() as any).n as number;
    activeAgents += (db.prepare("SELECT COUNT(*) AS n FROM agents WHERE status = 'active'").get() as any).n as number;
    requestsToday += ((db.prepare("SELECT SUM(requests) AS n FROM usage WHERE day = ?").get(day) as any).n ?? 0) as number;
  }, "licence");
  return {
    company: HOSTED ? `Hosted ObeyMe, ${companyCount()} company accounts` : org()?.name ?? null,
    version: VERSION,
    location: f.location,
    demo: !!f.demo,
    people, activeAgents, requestsToday,
  };
}

export async function checkIn(): Promise<void> {
  if (!enabled()) return;
  try {
    const r = await fetch(`${url}/api/v1/checkin`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(facts()),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) { console.error(`licence: the console answered ${r.status}; nothing changed.`); return; }
    const b: any = await r.json();
    if (b.status !== "active" && b.status !== "suspended") return;
    setRootSetting("licence", { status: b.status, reason: b.reason ?? null, effectiveAt: b.effectiveAt ?? null, checkedAt: now(), message: b.message ?? null } satisfies Licence);
  } catch (e) {
    console.error(`licence: could not reach the console (${(e as Error).message}); nothing changed.`);
  }
}

export function start(): NodeJS.Timeout | null {
  if (!enabled()) return null;
  setTimeout(() => void checkIn(), 5_000);
  return setInterval(() => void checkIn(), 3600_000);
}

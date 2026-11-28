/**
 * Limits for hosted company accounts, so one account cannot fill the shared
 * server for everyone else. A company's own ObeyMe has no such limits.
 */
import { db, HOSTED, now } from "./db.ts";
import { HttpError } from "./http.ts";

const n = (v: string | undefined, d: number) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.floor(x) : d; };
export const LIMITS = {
  agents: n(process.env.OBEYME_HOSTED_AGENTS, 50),
  providers: n(process.env.OBEYME_HOSTED_PROVIDERS, 20),
  tools: n(process.env.OBEYME_HOSTED_TOOLS, 50),
  people: n(process.env.OBEYME_HOSTED_PEOPLE, 200),
  requestsPerDay: n(process.env.OBEYME_HOSTED_DAILY_REQUESTS, 5000),
};
const COUNT: Record<"agents" | "providers" | "tools" | "people", string> = {
  agents: "SELECT COUNT(*) AS n FROM agents WHERE status != 'revoked'",
  providers: "SELECT COUNT(*) AS n FROM providers",
  tools: "SELECT COUNT(*) AS n FROM tools",
  people: "SELECT (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM invites WHERE expires_at > ?) AS n",
};
const WORD = { agents: "agents", providers: "AI providers", tools: "tools", people: "people and invitations" };

/** Refuses one more of something when a hosted account is at its limit. */
export function allowOneMore(kind: keyof typeof COUNT): void {
  if (!HOSTED) return;
  const st = db.prepare(COUNT[kind]);
  const have = ((kind === "people" ? st.get(now()) : st.get()) as { n: number }).n;
  if (have >= LIMITS[kind]) throw new HttpError(403, `This hosted account allows up to ${LIMITS[kind]} ${WORD[kind]}. For more, run your own ObeyMe.`, "hosted_limit");
}
/** Whether a hosted account has used today's requests. */
export function dailyFull(day: string): boolean {
  if (!HOSTED) return false;
  const used = ((db.prepare("SELECT SUM(requests) AS n FROM usage WHERE day = ?").get(day) as { n: number | null }).n ?? 0);
  return used >= LIMITS.requestsPerDay;
}

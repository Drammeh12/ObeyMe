/**
 * The lock-out from Bash Cloud's shield.
 *
 * ObeyMe runs on Bash Cloud behind Lucent Shield. When someone attacks it again after
 * two warnings, Bash Cloud locks their browser out and sends ObeyMe one message, over
 * its private channel, with the attacker's session cookie or agent key and ObeyMe's own
 * key (BASHCLOUD_SHIELD_KEY). ObeyMe then:
 *   - switches that person's account off and signs them out everywhere, or
 *   - pauses the agent whose key was used,
 * and records a signed receipt. An owner or admin can switch the account back on in
 * People, or resume the agent.
 */
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json, cookies } from "./http.ts";
import { HOSTED, inSpace, spaceExists, lookup, db } from "./db.ts";
import { sha256 } from "./crypto.ts";
import * as auth from "./auth.ts";
import * as reg from "./registry.ts";
import { issue } from "./receipts.ts";

export const LOCKOUT_PATH = "/.well-known/bash-cloud/lockout";
const REASON = "Locked out by Lucent Shield: attacked ObeyMe again after two warnings";

function keyOk(req: IncomingMessage): boolean {
  const want = (process.env.BASHCLOUD_SHIELD_KEY ?? "").trim();
  const got = String(req.headers["x-bashcloud-shield-key"] ?? "");
  return !!want && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export async function lockout(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Only Bash Cloud has the key; to anyone else this address does not exist.
  if (req.method !== "POST" || !keyOk(req)) return void json(res, 404, { error: "Not found." });
  req.resume();
  const c = cookies(req);
  const space = HOSTED ? (c.om_space && spaceExists(c.om_space) ? c.om_space : "main") : "main";
  const out: string[] = inSpace(space, () => {
    const did: string[] = [];
    const s = auth.session(c.om_session);
    if (s && !s.user.disabled) {
      db.prepare("UPDATE users SET disabled = 1 WHERE id = ?").run(s.user.id);
      auth.endAllSessions(s.user.id);
      issue({ kind: "security.locked-out", decision: "RECORD", reason: `${REASON}. ${s.user.name}'s access was removed; an owner or admin can restore it in People.`, policy: "lucent-shield", actor: { id: "lucent-shield", email: "Lucent Shield" }, agent: null, detail: { user: s.user.id } } as any);
      did.push("account");
    }
    return did;
  });
  // An agent's key: paused in the company it belongs to.
  const key = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "").trim();
  const agentSpace = key && HOSTED ? lookup("agent", sha256(key)) : key ? "main" : null;
  if (agentSpace) out.push(...inSpace(agentSpace, () => {
    const did: string[] = [];
    const a = reg.agentByKey(key);
    if (a && a.status === "active") {
      reg.setAgentStatus(a, "paused");
      issue({ kind: "security.agent-paused", decision: "RECORD", reason: `${REASON}. Agent ${a.name} was paused; its owner can resume it.`, policy: "lucent-shield", actor: { id: "lucent-shield", email: "Lucent Shield" }, agent: { id: a.id, name: a.name, owner: a.ownerName }, detail: {} } as any);
      did.push("agent");
    }
    return did;
  }));
  if (out.length) console.log(`shield: locked out ${out.join(" and ")} after two warnings`);
  json(res, 200, { locked: out.length > 0, what: out });
}

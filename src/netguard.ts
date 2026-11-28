/**
 * Outbound address guard. In a hosted ObeyMe, strangers create accounts, so the
 * addresses they give (AI providers, tools, company sign-in) must never reach
 * the server's own network: loopback, private ranges, link-local and cloud
 * metadata, carrier-grade NAT, multicast and reserved space. Each address is
 * checked when it is saved and again, by its resolved IP addresses, before
 * every request (so a name that later points inside is still refused).
 *
 * One-company installations are run by the organisation itself, whose own
 * models often sit on its own network, so there only cloud metadata is blocked
 * (registry.checkUrl), unless OBEYME_BLOCK_PRIVATE=1.
 */
import { BlockList, isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { HOSTED } from "./db.ts";
import { HttpError } from "./http.ts";

export const GUARDED = (HOSTED || process.env.OBEYME_BLOCK_PRIVATE === "1") && process.env.OBEYME_ALLOW_PRIVATE_URLS !== "1";

const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) blocked.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 128], ["::1", 128], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]] as const) blocked.addSubnet(net, bits, "ipv6");

/** True when an IP address belongs to a private, local or reserved range. */
export function isInternal(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return blocked.check(ip, "ipv4");
  if (v === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return blocked.check(mapped[1], "ipv4");
    return blocked.check(ip, "ipv6");
  }
  return true; // not an address at all: refuse
}

const cache = new Map<string, { at: number; ok: boolean }>();
/** Refuses an address that is, or resolves to, the server's own network. */
export async function guardUrl(raw: string, what: string): Promise<void> {
  if (!GUARDED) return;
  let u: URL;
  try { u = new URL(raw); } catch { throw new HttpError(400, `${what}: not a valid address.`, "bad_url"); }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && process.env.OBEYME_ALLOW_HTTP === "1")) throw new HttpError(400, `${what}: the address must start with https://`, "bad_url");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const hit = cache.get(host);
  if (hit && Date.now() - hit.at < 60_000) { if (!hit.ok) throw refuse(what); return; }
  let addrs: string[];
  if (isIP(host)) addrs = [host];
  else if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local") || !host.includes(".")) addrs = ["127.0.0.1"];
  else {
    try { addrs = (await lookup(host, { all: true, verbatim: true })).map((a) => a.address); }
    catch { throw new HttpError(400, `${what}: that address could not be found.`, "bad_url"); }
  }
  const ok = addrs.length > 0 && addrs.every((a) => !isInternal(a));
  cache.set(host, { at: Date.now(), ok });
  if (cache.size > 2000) cache.clear();
  if (!ok) throw refuse(what);
}
const refuse = (what: string) => new HttpError(400, `${what}: addresses inside this server's own network are not allowed here. Use a public https address.`, "blocked_url");

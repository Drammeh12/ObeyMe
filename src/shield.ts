/**
 * The link to Lucent Shield, Bash Lucent's security product.
 *
 * With LUCENT_SHIELD_URL and LUCENT_SHIELD_APP_KEY set (the app key comes from
 * Lucent Shield: Assets, then "Connect your app" on the card for ObeyMe),
 * ObeyMe reports what its gateway sees using Lucent Shield's own SDK:
 *   - sign-in failures and unknown agent keys (someone guessing keys),
 *   - refused agent actions and refused AI routes (an agent probing beyond its authority),
 *   - tool and provider failures.
 * Lucent Shield's Detective then opens incidents for key guessing, probing and
 * error spikes. Only counts, addresses and short descriptions are sent: never
 * prompts, answers, keys or tool inputs.
 */
import { LucentShield } from "../vendor/lucent-shield.mjs";

const url = (process.env.LUCENT_SHIELD_URL ?? "").trim();
const key = (process.env.LUCENT_SHIELD_APP_KEY ?? "").trim();
let client: LucentShield | null = url && key ? new LucentShield({ url, key, flushSeconds: Number(process.env.LUCENT_SHIELD_FLUSH_SECONDS) || 30 }) : null;

export const connected = () => !!client;
export const target = () => (client ? url : null);
export const keyRefused = (ip: string) => client?.loginFailed({ ip, user: "agent-key" });
export const loginFailed = (ip: string, email: string) => client?.loginFailed({ ip, user: email });
export const loginOk = (ip: string, email: string) => client?.loginSucceeded({ ip, user: email });
export const denied = (ip: string, path: string) => client?.accessDenied({ ip, path, status: 403 });
export const error = (message: string, path: string) => client?.error(new Error(message), { path });
export const flush = () => client?.flush() ?? Promise.resolve(null);
export function close(): void { client?.close(); client = null; }

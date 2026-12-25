/**
 * The live face check: proof that a real person is opening an account, not a script or an AI agent.
 *
 * How it works:
 *  - The browser asks for a check. The server picks three random challenges (turn your head left,
 *    turn it right, open your mouth wide and close it, smile) in a random order, and gives the browser a secret.
 *  - The person does them in front of the camera, on this computer or on a phone (the computer shows
 *    a QR code; the phone gets a separate one-time code). A small open-source face model
 *    (face-api, MIT licence, served from ObeyMe itself) runs inside their browser.
 *  - The browser sends back only measurements: for each challenge, when it started, when it was done,
 *    and the number that proved it (how far the head turned, how open the mouth was, how big the
 *    smile). No picture or video ever leaves the device, and nothing about the face is stored.
 *  - The server checks the challenges were done in its order, at human speed, starting from a
 *    neutral face each time. A photo cannot turn its head; a recording cannot know the random order.
 *  - Sign-up then hands over the secret once. The check is used up and forgotten.
 *
 * Honest limits: this stops bots, scripts and AI agents signing up in bulk. It does not prove who the
 * person is (that needs a licensed identity check against government records), and someone who
 * rewrites the page's code could still fake measurements; the order, timing and rate limits make that
 * slow and noisy. Sessions live in memory for 10 minutes and are never written to disk.
 *
 *   OBEYME_HUMAN_CHECK=1   require it for new accounts; =0 never. Default: on for hosted ObeyMe.
 */
import { randomBytes, randomInt, createHash, timingSafeEqual } from "node:crypto";
import { HttpError } from "./http.ts";
import { HOSTED } from "./db.ts";

export type Challenge = "left" | "right" | "mouth" | "smile";
export const CHALLENGE_TEXT: Record<Challenge, string> = {
  left: "Turn your head to your left",
  right: "Turn your head to your right",
  mouth: "Open your mouth wide, then close it",
  smile: "Give a big smile",
};
const ALL: Challenge[] = ["left", "right", "mouth", "smile"];

export interface Step { challenge: Challenge; startedAt: number; doneAt: number; value: number; neutral: number }
export interface Evidence { steps: Step[]; frames: number; faceFrames: number; multiFaces: number }

type Status = "pending" | "passed" | "failed";
interface Session {
  id: string; secret: string; phone: string;
  challenges: Challenge[]; created: number; expires: number;
  status: Status; tries: number; passedAt: number | null; used: boolean; via: "this" | "phone" | null;
}

const TTL = 10 * 60_000;
const USE_WITHIN = 15 * 60_000;
const MAX_TRIES = 5;
const sessions = new Map<string, Session>();
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function required(): boolean {
  const v = (process.env.OBEYME_HUMAN_CHECK ?? "").trim();
  return v === "1" ? true : v === "0" ? false : HOSTED;
}

function sweep(now = Date.now()) {
  for (const [k, s] of sessions) if (s.expires < now && !(s.status === "passed" && !s.used && (s.passedAt ?? 0) + USE_WITHIN > now)) sessions.delete(k);
  if (sessions.size > 20_000) throw new HttpError(503, "Too many checks are open right now. Try again in a few minutes.", "busy");
}

function pick(): Challenge[] {
  const order = [...ALL];
  for (let i = order.length - 1; i > 0; i--) { const j = randomInt(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
  const three = order.slice(0, 3);
  // At least one head turn: the hardest thing for a still picture to do.
  if (!three.includes("left") && !three.includes("right")) three[randomInt(3)] = randomInt(2) ? "left" : "right";
  return three;
}

const pub = (s: Session) => ({ challenges: s.challenges.map((c) => ({ id: c, text: CHALLENGE_TEXT[c] })), expiresAt: new Date(s.expires).toISOString() });

export function start() {
  sweep();
  const id = randomBytes(12).toString("base64url");
  const secret = randomBytes(24).toString("base64url");
  const phone = randomBytes(18).toString("base64url");
  const now = Date.now();
  const s: Session = { id, secret: hash(secret), phone: hash(phone), challenges: pick(), created: now, expires: now + TTL, status: "pending", tries: 0, passedAt: null, used: false, via: null };
  sessions.set(id, s);
  return { id, secret, phoneCode: phone, ...pub(s) };
}

function find(id: unknown): Session {
  const s = typeof id === "string" ? sessions.get(id) : undefined;
  if (!s || s.expires < Date.now() && s.status !== "passed") throw new HttpError(404, "This check has expired. Start a new one.", "check_expired");
  return s;
}

/** Who is holding this check: the computer that started it (secret) or the phone (its code). */
function holder(s: Session, b: { secret?: unknown; code?: unknown }): "this" | "phone" {
  if (typeof b.secret === "string" && same(hash(b.secret), s.secret)) return "this";
  if (typeof b.code === "string" && same(hash(b.code), s.phone)) return "phone";
  throw new HttpError(403, "This check belongs to another device.", "check_not_yours");
}

/** The phone opens the QR link: it gets the challenges, not the computer's secret. */
export function forPhone(b: { id?: unknown; code?: unknown }) {
  const s = find(b.id);
  holder(s, { code: b.code });
  if (s.status !== "pending") throw new HttpError(409, s.status === "passed" ? "This check is already done. Go back to your computer." : "This check failed. Start a new one on your computer.", "check_closed");
  return pub(s);
}

export function status(b: { id?: unknown; secret?: unknown }) {
  const s = find(b.id);
  holder(s, { secret: b.secret });
  return { status: s.status, via: s.via };
}

/** Why these measurements do not show a live person doing the challenges, or null if they do. */
export function judge(ch: Challenge[], e: Evidence, started: number, now: number): string | null {
  if (!e || !Array.isArray(e.steps) || e.steps.length !== ch.length) return "The challenges were not all done.";
  const frames = Number(e.frames), faceFrames = Number(e.faceFrames), multi = Number(e.multiFaces);
  if (!Number.isFinite(frames) || frames < 15) return "The camera did not run long enough.";
  if (!Number.isFinite(faceFrames) || faceFrames / frames < 0.6) return "Your face was not in view for most of the check.";
  if (Number.isFinite(multi) && multi / frames > 0.2) return "More than one face was in view. Do the check on your own.";
  let prev = started - 5_000;
  for (let i = 0; i < ch.length; i++) {
    const st = e.steps[i] as Step;
    if (!st || st.challenge !== ch[i]) return "The challenges were done in the wrong order.";
    const a = Number(st.startedAt), d = Number(st.doneAt), v = Number(st.value), n = Number(st.neutral);
    if (![a, d, v, n].every(Number.isFinite)) return "The measurements were incomplete.";
    if (a < prev || d < a) return "The timings do not add up.";
    if (d - a < 400) return "That was faster than a person moves.";
    if (d - a > 60_000) return "A challenge took too long.";
    if (d > now + 5_000) return "The timings do not add up.";
    prev = d;
    // Each challenge must start from a neutral face and reach a clear movement.
    if (st.challenge === "left" && !(n < 0.12 && v > 0.22)) return "The head turn to the left was not clear.";
    if (st.challenge === "right" && !(n > -0.12 && v < -0.22)) return "The head turn to the right was not clear.";
    if (st.challenge === "mouth" && !(n < 0.15 && v > 0.4)) return "The mouth did not open clearly.";
    if (st.challenge === "smile" && !(n < 0.5 && v > 0.7)) return "The smile was not clear.";
  }
  if (now - started < 2_500) return "That was faster than a person moves.";
  return null;
}

export function submit(b: { id?: unknown; secret?: unknown; code?: unknown; evidence?: any }) {
  const s = find(b.id);
  const who = holder(s, b);
  if (s.status !== "pending") throw new HttpError(409, "This check is already finished.", "check_closed");
  s.tries++;
  const why = judge(s.challenges, b.evidence, s.created, Date.now());
  if (why) {
    if (s.tries >= MAX_TRIES) s.status = "failed";
    return { status: s.status, passed: false, reason: s.status === "failed" ? `${why} Too many tries: start a new check.` : why, triesLeft: MAX_TRIES - s.tries };
  }
  s.status = "passed"; s.passedAt = Date.now(); s.via = who;
  return { status: s.status, passed: true };
}

/** Sign-up hands the check over once. Throws unless it passed, recently, and was not used before. */
export function consume(id: unknown, secret: unknown): void {
  if (!required()) return;
  const s = typeof id === "string" ? sessions.get(id) : undefined;
  const ok = s && typeof secret === "string" && same(hash(secret), s.secret) && s.status === "passed" && !s.used && (s.passedAt ?? 0) + USE_WITHIN > Date.now();
  if (!ok) throw new HttpError(400, "Please do the quick face check first, to show you are a real person.", "human_check_needed");
  s!.used = true;
  sessions.delete(s!.id);
}

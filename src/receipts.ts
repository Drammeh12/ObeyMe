/**
 * Sovereignty Receipts.
 *
 * Every decision ObeyMe takes (an AI request, an agent action, an approval, a
 * revocation, a change by an administrator) produces a receipt that says who
 * acted, on whose authority, at which data level, where the data went, which
 * rule decided, and what happened.
 *
 * Receipts are append-only (the database refuses changes and deletions), each
 * one includes the hash of the one before it, and each hash is signed with
 * this installation's Ed25519 key. Anyone holding the public key can check an
 * exported set of receipts offline (scripts/verify-receipts.mjs).
 *
 * What a receipt proves: that the record has not been changed since it was
 * written, and which installation wrote it. It does not prove that what was
 * recorded was true; it records what ObeyMe saw and decided.
 */
import { db, tx, now } from "./db.ts";
import * as install from "./location.ts";
import { sha256, signReceipt, verifyReceiptSignature, receiptKeyId, receiptPublicPem, signReceiptPq, verifyReceiptPq, receiptPqPublic, PQ_AVAILABLE, id as newId } from "./crypto.ts";

export type Decision = "ALLOW" | "DENY" | "REQUIRE_APPROVAL" | "RESTRICT" | "ESCALATE" | "RECORD";

export interface ReceiptInput {
  kind: string;
  decision: Decision;
  reason: string;
  policy?: string;
  agent?: { id: string; name: string; owner?: string; department?: string } | null;
  authority?: string[];
  actor?: { id: string; email: string } | null;
  level?: { declared?: number; detected?: number; effective?: number } | null;
  route?: { provider: string; location: string; model: string } | null;
  sensitive?: { type: string; count: number }[];
  redacted?: boolean;
  /** Keyed fingerprints (see crypto.fingerprint), never the text itself. */
  promptHash?: string | null;
  responseHash?: string | null;
  usage?: { prompt?: number; completion?: number; total?: number } | null;
  action?: { id: string; tool: string; amount?: number | null; status?: string } | null;
  detail?: Record<string, unknown>;
}

/** JSON with keys in a fixed order, so the same receipt always hashes the same. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

const GENESIS = "0".repeat(64);

/** A receipt id given out before the receipt is written (a streamed answer gets it in the first header). */
export const reserveId = () => newId("rcp");

export function issue(input: ReceiptInput, presetId?: string): { id: string; seq: number; hash: string } {
  return tx(() => {
    const last = db.prepare("SELECT seq, hash FROM receipts ORDER BY seq DESC LIMIT 1").get() as { seq: number; hash: string } | undefined;
    const seq = (last?.seq ?? 0) + 1;
    const body = { ...input, installation: { location: install.location, demo: install.demo || undefined }, id: presetId ?? newId("rcp"), seq, at: now(), key: receiptKeyId() };
    const prev = last?.hash ?? GENESIS;
    const hash = sha256(prev + canonical(body));
    const signature = signReceipt(hash);
    const pq = signReceiptPq(hash); // ML-DSA-65 on Node 24+
    db.prepare("INSERT INTO receipts (seq, id, at, kind, agent_id, decision, body, prev_hash, hash, signature, pq_signature) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(seq, body.id, body.at, input.kind, input.agent?.id ?? null, input.decision, JSON.stringify(body), prev, hash, signature, pq);
    return { id: body.id, seq, hash };
  });
}

export interface StoredReceipt { seq: number; id: string; body: any; prev_hash: string; hash: string; signature: string; pq_signature?: string | null }
const parse = (r: any): StoredReceipt => ({ seq: r.seq, id: r.id, body: JSON.parse(r.body), prev_hash: r.prev_hash, hash: r.hash, signature: r.signature, pq_signature: r.pq_signature ?? null });

export function get(receiptId: string): StoredReceipt | null {
  const r = db.prepare("SELECT * FROM receipts WHERE id = ?").get(receiptId);
  return r ? parse(r) : null;
}

export function list(q: { agent?: string; kind?: string; decision?: string; before?: number; limit?: number } = {}): StoredReceipt[] {
  const where: string[] = [], args: any[] = [];
  if (q.agent) { where.push("agent_id = ?"); args.push(q.agent); }
  if (q.kind) { where.push("kind LIKE ?"); args.push(`${q.kind}%`); }
  if (q.decision) { where.push("decision = ?"); args.push(q.decision); }
  if (q.before) { where.push("seq < ?"); args.push(q.before); }
  args.push(Math.min(Math.max(q.limit ?? 50, 1), 1000));
  return (db.prepare(`SELECT * FROM receipts ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY seq DESC LIMIT ?`).all(...args) as any[]).map(parse);
}

/** Checks one receipt: its hash matches its content and the signature is this installation's. */
export function checkOne(r: StoredReceipt, publicPem = receiptPublicPem()): boolean {
  if (sha256(r.prev_hash + canonical(r.body)) !== r.hash || !verifyReceiptSignature(r.hash, r.signature, publicPem)) return false;
  // A post-quantum signature, when present, must be right too (checked on runtimes that support ML-DSA).
  if (r.pq_signature && PQ_AVAILABLE && !verifyReceiptPq(r.hash, r.pq_signature)) return false;
  return true;
}

/** Walks the whole chain. */
export function verifyChain(): { ok: boolean; count: number; problem?: string } {
  let prev = GENESIS, count = 0, pqSince = 0;
  for (const raw of db.prepare("SELECT * FROM receipts ORDER BY seq").iterate() as Iterable<any>) {
    const r = parse(raw);
    count++;
    if (r.prev_hash !== prev) return { ok: false, count, problem: `Receipt ${r.seq} does not follow receipt ${r.seq - 1}.` };
    if (!checkOne(r)) return { ok: false, count, problem: `Receipt ${r.seq} was changed after it was written, or its signature is wrong.` };
    // Once receipts are signed post-quantum, every later one must be too: a missing one means it was tampered with.
    if (r.pq_signature) pqSince ||= r.seq;
    else if (pqSince && PQ_AVAILABLE) return { ok: false, count, problem: `Receipt ${r.seq} is missing its post-quantum signature, though receipts since ${pqSince} have one.` };
    prev = r.hash;
  }
  return { ok: true, count };
}

/** Everything an auditor needs to check the receipts on their own computer. */
export function exportAll(from = 1, to = Number.MAX_SAFE_INTEGER) {
  const rows = (db.prepare("SELECT * FROM receipts WHERE seq BETWEEN ? AND ? ORDER BY seq").all(from, to) as any[]).map(parse);
  return { format: "obeyme-receipts/1", exportedAt: now(), publicKey: receiptPublicPem(), keyId: receiptKeyId(), pqPublicKey: receiptPqPublic(), pqAlg: receiptPqPublic() ? "ML-DSA-65" : null, receipts: rows };
}

#!/usr/bin/env node
// Checks an export of ObeyMe Sovereignty Receipts on your own computer, without
// trusting the server that produced it:
//   node scripts/verify-receipts.mjs obeyme-receipts-2026-11-27.json [public-key.pem]
// With a public key file (from /.well-known/obeyme-receipt-key, saved earlier),
// the export's own key must match it, so a forged export with a new key fails.
// Needs Node.js 18 or newer, nothing else. On Node.js 24+ it also checks the
// post-quantum signatures (ML-DSA-65, FIPS 204) that newer receipts carry.
import { readFileSync } from "node:fs";
import { createHash, createPublicKey, verify } from "node:crypto";

const [file, pemFile] = process.argv.slice(2);
if (!file) { console.error("Usage: node verify-receipts.mjs <export.json> [public-key.pem]"); process.exit(2); }
const exp = JSON.parse(readFileSync(file, "utf8"));
const pem = pemFile ? readFileSync(pemFile, "utf8") : exp.publicKey;
if (pemFile && pem.trim() !== String(exp.publicKey).trim()) { console.error("FAIL: the export was signed with a different key from the one you trust."); process.exit(1); }
const key = createPublicKey(pem);
let pqKey = null, pqNote = "";
if (exp.pqPublicKey) {
  try { pqKey = createPublicKey({ key: Buffer.from(exp.pqPublicKey, "base64"), format: "der", type: "spki" }); verify(null, Buffer.from("x"), pqKey, Buffer.alloc(3309)); }
  catch { pqKey = null; pqNote = " (post-quantum signatures not checked: this Node.js has no ML-DSA; use Node.js 24 or newer)"; }
}
const canonical = (v) => v === null || typeof v !== "object" ? JSON.stringify(v ?? null) : Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
let prev = null, n = 0, pq = 0, pqSince = 0;
for (const r of exp.receipts) {
  if (prev !== null && r.prev_hash !== prev) { console.error(`FAIL: receipt ${r.seq} does not follow the one before it (missing or reordered receipts).`); process.exit(1); }
  const hash = createHash("sha256").update(r.prev_hash + canonical(r.body)).digest("hex");
  if (hash !== r.hash) { console.error(`FAIL: receipt ${r.seq} was changed after it was written.`); process.exit(1); }
  if (!verify(null, Buffer.from(r.hash), key, Buffer.from(r.signature, "base64url"))) { console.error(`FAIL: receipt ${r.seq} has a signature that does not match the key.`); process.exit(1); }
  if (r.pq_signature) {
    pqSince ||= r.seq;
    if (pqKey && !verify(null, Buffer.from(r.hash), pqKey, Buffer.from(r.pq_signature, "base64url"))) { console.error(`FAIL: receipt ${r.seq} has a post-quantum signature that does not match the key.`); process.exit(1); }
    if (pqKey) pq++;
  } else if (pqSince && pqKey) { console.error(`FAIL: receipt ${r.seq} is missing its post-quantum signature, though receipts since ${pqSince} have one.`); process.exit(1); }
  prev = r.hash; n++;
}
console.log(`OK: ${n} receipts checked. Every one is unchanged, in order, and signed by key ${exp.keyId}.${pq ? ` ${pq} also carry a valid post-quantum (ML-DSA-65) signature.` : ""}${pqNote}`);

/**
 * Keys and secrets.
 *
 * - The master key (OBEYME_DATA_KEY, 32 bytes in base64, else a file created
 *   once in the data directory, readable only by this server) seals provider
 *   API keys, tool secrets and any stored prompt text with AES-256-GCM. Each
 *   sealed value is bound to what it belongs to, so it cannot be moved to
 *   another record.
 * - The receipt key (Ed25519) signs every Sovereignty Receipt. Its public half
 *   is published so anyone can check a receipt without trusting this server.
 * - Passwords use scrypt; keys and tokens are stored only as SHA-256 hashes.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, scryptSync, timingSafeEqual, generateKeyPairSync, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify, type KeyObject } from "node:crypto";
import { ARGON2_AVAILABLE, argonHash, argonCheck, isArgon, argonUpgradeDue } from "./argon.ts";
import { HybridSigner, PQ_AVAILABLE } from "./hybrid.ts";
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { dataDir, spaceCache } from "./db.ts";

function secretFile(name: string, make: () => string): string {
  const file = join(dataDir(), name);
  if (!existsSync(file)) {
    writeFileSync(file, make(), { mode: 0o600 });
    try { chmodSync(file, 0o600); } catch { /* best effort */ }
  }
  return readFileSync(file, "utf8").trim();
}

// Keys are loaded once per company space (hosted ObeyMe has one set per company).
function masterKey(): Buffer {
  const have = spaceCache().get("master") as Buffer | undefined;
  if (have) return have;
  const env = (process.env.OBEYME_DATA_KEY ?? "").trim();
  const b64 = env || secretFile("master.key", () => randomBytes(32).toString("base64"));
  const key = Buffer.from(b64, "base64");
  if (key.length !== 32) throw new Error("OBEYME_DATA_KEY must be 32 random bytes in base64 (openssl rand -base64 32).");
  spaceCache().set("master", key);
  return key;
}
export const masterFromEnv = () => !!(process.env.OBEYME_DATA_KEY ?? "").trim();

/** Seals a value for one purpose ("provider:<id>"); only that purpose can open it. */
export function seal(plain: string, purpose: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", masterKey(), iv);
  c.setAAD(Buffer.from(purpose));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1.${iv.toString("base64url")}.${c.getAuthTag().toString("base64url")}.${body.toString("base64url")}`;
}
export function open(sealed: string, purpose: string): string {
  const [v, iv, tag, body] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || body === undefined) throw new Error("Not a sealed value.");
  const d = createDecipheriv("aes-256-gcm", masterKey(), Buffer.from(iv, "base64url"));
  d.setAAD(Buffer.from(purpose));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
}

/** Seals bytes (a backup): "OBK1", 12-byte IV, 16-byte tag, then the ciphertext, bound to a purpose. */
export function sealBytes(plain: Buffer, purpose: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", masterKey(), iv);
  c.setAAD(Buffer.from(purpose));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from("OBK1"), iv, c.getAuthTag(), body]);
}
export function openBytes(sealed: Buffer, purpose: string): Buffer {
  if (sealed.subarray(0, 4).toString() !== "OBK1") throw new Error("Not an ObeyMe backup.");
  const d = createDecipheriv("aes-256-gcm", masterKey(), sealed.subarray(4, 16));
  d.setAAD(Buffer.from(purpose));
  d.setAuthTag(sealed.subarray(16, 32));
  return Buffer.concat([d.update(sealed.subarray(32)), d.final()]);
}

export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
/**
 * A keyed fingerprint of a prompt or answer (HMAC-SHA256 with a key derived
 * from the master key). It proves later that a given text is the one sent,
 * but unlike a plain hash it cannot be reversed by trying every possible BVN
 * or phone number, because the key never leaves this server.
 */
export function fingerprint(text: string): string {
  return createHmac("sha256", createHmac("sha256", masterKey()).update("obeyme-fingerprint-v1").digest()).update(text).digest("hex");
}
export const token = (prefix: string, bytes = 32) => `${prefix}${randomBytes(bytes).toString("base64url")}`;
export const id = (prefix: string) => `${prefix}_${randomBytes(10).toString("hex")}`;

export function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Argon2id when this runtime has it (Node 24.7+), else scrypt with a per-password salt: "scrypt$N$salt$hash". */
export function hashPassword(password: string): string {
  if (ARGON2_AVAILABLE) return argonHash(password);
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}
export function checkPassword(password: string, stored: string | null): boolean {
  if (!stored) {
    // Spend the same time as a real check, so timing does not reveal which accounts exist.
    if (ARGON2_AVAILABLE) argonCheck(password, DUMMY_ARGON!); else scryptSync(password, "obeyme-no-user", 64, { N: 16384, r: 8, p: 1 });
    return false;
  }
  if (isArgon(stored)) return argonCheck(password, stored);
  const [alg, n, salt, hash] = stored.split("$");
  if (alg !== "scrypt") return false;
  const got = scryptSync(password, Buffer.from(salt, "base64url"), 64, { N: Number(n), r: 8, p: 1 });
  const want = Buffer.from(hash, "base64url");
  return got.length === want.length && timingSafeEqual(got, want);
}

const DUMMY_ARGON = ARGON2_AVAILABLE ? argonHash(randomBytes(12).toString("hex")) : null;
/** An older (scrypt) hash, to be replaced with Argon2id at the next correct sign-in. */
export const passwordUpgradeDue = (stored: string | null) => argonUpgradeDue(stored);

function receiptPrivate(): KeyObject {
  const have = spaceCache().get("receipt") as KeyObject | undefined;
  if (have) return have;
  const env = (process.env.OBEYME_RECEIPT_KEY ?? "").trim();
  const pem = env ? env.replace(/\\n/g, "\n") : secretFile("receipt.key", () => generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string);
  const k = createPrivateKey(pem);
  spaceCache().set("receipt", k);
  return k;
}
export function receiptPublicPem(): string {
  return createPublicKey(receiptPrivate()).export({ type: "spki", format: "pem" }) as string;
}
export const receiptKeyId = () => sha256(receiptPublicPem()).slice(0, 16);
export const signReceipt = (hash: string) => edSign(null, Buffer.from(hash), receiptPrivate()).toString("base64url");
export function verifyReceiptSignature(hash: string, signature: string, publicPem = receiptPublicPem()): boolean {
  try { return edVerify(null, Buffer.from(hash), createPublicKey(publicPem), Buffer.from(signature, "base64url")); } catch { return false; }
}

/* ----- post-quantum receipt signatures (ML-DSA-65, FIPS 204) -----
 * The ML-DSA key is derived from the receipt key, so there is still one key to keep.
 * Available on Node.js 24+; on older runtimes receipts carry Ed25519 only. */
function receiptPq(): KeyObject | null {
  if (!PQ_AVAILABLE) return null;
  const have = spaceCache().get("receipt-pq") as KeyObject | undefined;
  if (have) return have;
  const raw = (receiptPrivate().export({ format: "der", type: "pkcs8" }) as Buffer).subarray(-32);
  const seed = Buffer.from(hkdfSync("sha512", raw, Buffer.alloc(0), "obeyme receipt ml-dsa-65", 32));
  const k = new HybridSigner(raw, seed).pq;
  if (k) spaceCache().set("receipt-pq", k);
  return k;
}
export const receiptPostQuantum = () => !!receiptPq();
export function receiptPqPublic(): string | null {
  const k = receiptPq();
  return k ? (createPublicKey(k).export({ format: "der", type: "spki" }) as Buffer).toString("base64") : null;
}
export function signReceiptPq(hash: string): string | null {
  const k = receiptPq();
  return k ? edSign(null, Buffer.from(hash), k).toString("base64url") : null;
}
export function verifyReceiptPq(hash: string, signature: string, publicB64 = receiptPqPublic()): boolean {
  if (!publicB64) return false;
  try { return edVerify(null, Buffer.from(hash), createPublicKey({ key: Buffer.from(publicB64, "base64"), format: "der", type: "spki" }), Buffer.from(signature, "base64url")); } catch { return false; }
}
export { PQ_AVAILABLE };

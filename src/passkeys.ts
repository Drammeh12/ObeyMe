// Passkeys in ObeyMe: log in with a fingerprint, face or device PIN. Each company
// space keeps its own; only public keys are stored, never anything secret.
import { db, now } from "./db.ts";
import { newUserHandle, type NewPasskey, type StoredPasskey } from "./webauthn.ts";

export interface PasskeyRow { id: string; name: string; createdAt: string; lastUsedAt: string | null; backedUp: boolean }

export function handle(userId: string): string {
  const r = db.prepare("SELECT handle FROM passkey_handles WHERE user_id = ?").get(userId) as { handle: string } | undefined;
  if (r) return r.handle;
  const h = newUserHandle();
  db.prepare("INSERT INTO passkey_handles (user_id, handle) VALUES (?, ?)").run(userId, h);
  return h;
}
export const count = (userId: string) => (db.prepare("SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?").get(userId) as { n: number }).n;
export function list(userId: string): PasskeyRow[] {
  return (db.prepare("SELECT id, name, created_at, last_used_at, backed_up FROM passkeys WHERE user_id = ? ORDER BY created_at").all(userId) as any[])
    .map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at ?? null, backedUp: !!r.backed_up }));
}
export function ids(userId: string): { id: string; transports: string[] }[] {
  return (db.prepare("SELECT id, transports FROM passkeys WHERE user_id = ?").all(userId) as any[]).map((r) => ({ id: r.id, transports: JSON.parse(r.transports || "[]") }));
}
export function add(userId: string, p: NewPasskey, name: string): void {
  if (count(userId) >= 20) throw new Error("You can keep up to 20 passkeys. Remove one first.");
  db.prepare("INSERT INTO passkeys (id, user_id, public_key, alg, sign_count, name, aaguid, backed_up, transports, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(p.id, userId, p.publicKey, p.alg, p.signCount, name, p.aaguid, p.backedUp ? 1 : 0, JSON.stringify(p.transports), now());
}
export const remove = (userId: string, id: string) => Number(db.prepare("DELETE FROM passkeys WHERE user_id = ? AND id = ?").run(userId, id).changes) > 0;
export function find(id: string): (StoredPasskey & { userId: string }) | null {
  const r = db.prepare("SELECT p.*, h.handle FROM passkeys p JOIN passkey_handles h ON h.user_id = p.user_id WHERE p.id = ?").get(id) as any;
  return r ? { id: r.id, publicKey: r.public_key, alg: r.alg, signCount: r.sign_count, userHandle: r.handle, userId: r.user_id } : null;
}
export const used = (id: string, signCount: number) => void db.prepare("UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?").run(signCount, now(), id);

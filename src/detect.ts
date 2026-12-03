/**
 * Finds Nigerian personal and financial identifiers in text before it is sent
 * to an AI model, and can hide them.
 *
 *   BVN            11 digits beginning 22 (Bank Verification Number)
 *   NIN            11 digits, when the text says NIN or national identity
 *   phone          Nigerian mobile numbers: 070.., 080.., 081.., 090.., 091.. or +234
 *   account        10-digit NUBAN bank account numbers, when the text mentions an account
 *   card           13 to 19 digits that pass the Luhn check
 *   email          email addresses
 *
 * Any of the identifiers, cards or account numbers raises a request to data
 * Level 3 (regulated personal and financial data). Detection is pattern-based:
 * it catches the common written forms, not every possible way of writing a
 * number, so it is one layer of protection, not a guarantee. The data level
 * an administrator gives each agent is the main control.
 */

// "attachment" is a picture, file or sound inside a message: ObeyMe cannot read it, so it is treated as sensitive.
// "word" is a name the organisation listed as sensitive (a customer, a company, a project).
export type Kind = "bvn" | "nin" | "phone" | "account" | "card" | "email" | "attachment" | "word";
export const LABEL: Record<Kind, string> = { bvn: "BVN", nin: "NIN", phone: "phone number", account: "bank account number", card: "card number", email: "email address", attachment: "picture or file ObeyMe cannot read", word: "name on your sensitive list" };
const RAISES: Record<Kind, number> = { bvn: 3, nin: 3, card: 3, account: 3, phone: 2, email: 2, attachment: 3, word: 2 };

export interface Hit { kind: Kind; start: number; end: number; tag?: string }
/** The data level one kind of identifier raises a request to. */
export const levelOfKind = (k: Kind) => RAISES[k];

function luhn(digits: string): boolean {
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n; alt = !alt;
  }
  return sum % 10 === 0;
}

const near = (text: string, at: number, words: RegExp) => words.test(text.slice(Math.max(0, at - 40), at + 4).toLowerCase());

export function scan(text: string): Hit[] {
  const hits: Hit[] = [];
  const add = (kind: Kind, start: number, end: number) => { if (!hits.some((h) => start < h.end && end > h.start)) hits.push({ kind, start, end }); };
  let m: RegExpExecArray | null;

  const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  while ((m = email.exec(text))) add("email", m.index, m.index + m[0].length);

  // Cards first: long runs of digits, spaces or dashes allowed between groups.
  const card = /(?<![\d])(?:\d[ -]?){12,18}\d(?![\d])/g;
  while ((m = card.exec(text))) { const d = m[0].replace(/[ -]/g, ""); if (d.length >= 13 && d.length <= 19 && luhn(d)) add("card", m.index, m.index + m[0].length); }

  const phone = /(?<![\d+])(?:\+?234[\s-]?|0)[789][01]\d[\s-]?\d{3}[\s-]?\d{4}(?!\d)/g;
  while ((m = phone.exec(text))) add("phone", m.index, m.index + m[0].length);

  const eleven = /(?<!\d)\d{11}(?!\d)/g;
  while ((m = eleven.exec(text))) {
    if (near(text, m.index, /\bnin\b|national id|identity number|nimc/)) add("nin", m.index, m.index + 11);
    else if (m[0].startsWith("22") || near(text, m.index, /\bbvn\b|verification number/)) add("bvn", m.index, m.index + 11);
  }

  const ten = /(?<!\d)\d{10}(?!\d)/g;
  while ((m = ten.exec(text))) if (near(text, m.index, /account|acct|a\/c|nuban|bank/)) add("account", m.index, m.index + 10);

  return hits.sort((a, b) => a.start - b.start);
}

export interface Finding { type: Kind; count: number }

export function summarise(hits: Hit[]): Finding[] {
  const c = new Map<Kind, number>();
  for (const h of hits) c.set(h.kind, (c.get(h.kind) ?? 0) + 1);
  return [...c].map(([type, count]) => ({ type, count }));
}

/** The data level the content itself shows (1 when nothing was found). */
export const levelOf = (hits: Hit[]) => hits.reduce((l, h) => Math.max(l, RAISES[h.kind]), 1);

/** Replaces each identifier with a label such as [BVN hidden]. */
export function redact(text: string, hits = scan(text)): string {
  let out = "", at = 0;
  for (const h of hits) { out += text.slice(at, h.start) + `[${LABEL[h.kind]} hidden]`; at = h.end; }
  return out + text.slice(at);
}

// ---------- the organisation's own sensitive names, and masking ----------
/** A name the organisation lists as sensitive, with what it is (customer, company, project...). */
export interface Word { term: string; tag: string }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The identifiers, plus every listed name (whole words, any case). Longer names first, so "Ade Stores Ltd" wins over "Ade". */
export function scanWith(text: string, words: Word[] = []): Hit[] {
  const hits = scan(text);
  for (const w of [...words].sort((a, b) => b.term.length - a.term.length)) {
    if (w.term.length < 2) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${esc(w.term)}(?![\\p{L}\\p{N}])`, "giu");
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const start = m.index, end = start + m[0].length;
      if (!hits.some((h) => start < h.end && end > h.start)) hits.push({ kind: "word", start, end, tag: w.tag });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

const TOKEN: Record<Kind, string> = { bvn: "BVN", nin: "NIN", phone: "PHONE", account: "ACCOUNT", card: "CARD", email: "EMAIL", attachment: "FILE", word: "NAME" };

/**
 * Masking: each identifier or listed name becomes a placeholder such as [CUSTOMER_1] or [ACCOUNT_2].
 * The same value always gets the same placeholder, across every message in the request, so the AI can
 * still reason about it. The real values stay in the map, in memory, for this request only.
 */
export class Masker {
  private byValue = new Map<string, string>();
  private byToken = new Map<string, string>();
  private counts = new Map<string, number>();
  private words: Word[];
  constructor(words: Word[] = []) { this.words = words; }
  mask(text: string): string {
    const hits = scanWith(text, this.words);
    let out = "", at = 0;
    for (const h of hits) {
      const value = text.slice(h.start, h.end);
      const key = `${h.kind}:${h.tag ?? ""}:${value.toLowerCase().replace(/[\s-]/g, "")}`;
      let token = this.byValue.get(key);
      if (!token) {
        const base = h.kind === "word" ? (h.tag || "NAME").toUpperCase().replace(/[^A-Z]/g, "") || "NAME" : TOKEN[h.kind];
        const n = (this.counts.get(base) ?? 0) + 1;
        this.counts.set(base, n);
        token = `[${base}_${n}]`;
        this.byValue.set(key, token);
        this.byToken.set(token.slice(1, -1), value);
      }
      out += text.slice(at, h.start) + token;
      at = h.end;
    }
    return out + text.slice(at);
  }
  /** Puts the real values back, whether or not the AI kept the square brackets. */
  restore(text: string): string {
    if (!this.byToken.size) return text;
    return text.replace(/\[?\b([A-Z]{2,12}_\d{1,4})\b\]?/g, (whole, token) => this.byToken.get(token) ?? whole);
  }
  get size() { return this.byToken.size; }
}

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
export type Kind = "bvn" | "nin" | "phone" | "account" | "card" | "email" | "attachment";
export const LABEL: Record<Kind, string> = { bvn: "BVN", nin: "NIN", phone: "phone number", account: "bank account number", card: "card number", email: "email address", attachment: "picture or file ObeyMe cannot read" };
const RAISES: Record<Kind, number> = { bvn: 3, nin: 3, card: 3, account: 3, phone: 2, email: 2, attachment: 3 };

interface Hit { kind: Kind; start: number; end: number }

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

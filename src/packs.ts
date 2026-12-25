/**
 * Country rule packs.
 *
 * ObeyMe works for any company using AI agents. What changes from one country to another is the
 * data rules: which country data must stay in, who authorises sending it abroad, which laws a
 * finding points to, and the money agents work in. Those live here, one pack per country, and an
 * administrator picks the pack in Settings. Everything else (agents, keys, approvals, the kill
 * switch, the four data levels, the Vault, signed receipts) is the same in every pack.
 *
 * The four data levels and the rule "Level 3 and 4 stay in the country; Level 2 goes abroad only
 * with an authorisation" apply in every pack. The Nigeria pack follows NITDA's National Digital
 * Cloud Policy; the general pack applies the same levels for companies whose country has no pack
 * yet, without naming any law.
 *
 * Internally a provider's location is still stored as on_premises | nigeria | outside, where
 * "nigeria" means "in the chosen country". The stored value never changes, so existing data and
 * receipts keep working when the pack changes.
 */
import { setting } from "./db.ts";

export interface Pack {
  id: "ng" | "general";
  label: string;            // shown in Settings
  country: string;          // "Nigeria", or "your country"
  inText: string;           // "In Nigeria"
  outText: string;          // "Outside Nigeria"
  dataCentre: string;       // "a data centre in Nigeria"
  authority: string;        // who authorises Level 2 abroad
  authorisation: string;    // "NITDA's authorisation"
  identifiers: string;      // the identifiers ObeyMe treats as Level 3
  currency: { code: string; symbol: string; name: string; locale: string };
  rules: { cloud: string; payments: string; privacy: string };
  residencyRules: string[];
  promise: string;          // one line shown on every screen
}

export const PACKS: Record<Pack["id"], Pack> = {
  ng: {
    id: "ng",
    label: "Nigeria: NITDA, CBN and the Nigeria Data Protection Act",
    country: "Nigeria",
    inText: "In Nigeria",
    outText: "Outside Nigeria",
    dataCentre: "a data centre in Nigeria",
    authority: "NITDA",
    authorisation: "NITDA's authorisation",
    identifiers: "a BVN, NIN, account or card number",
    currency: { code: "NGN", symbol: "₦", name: "naira", locale: "en-NG" },
    rules: {
      cloud: "NITDA National Digital Cloud Policy (2026)",
      payments: "CBN rule on payment data staying in Nigeria (from 1 January 2027)",
      privacy: "Nigeria Data Protection Act 2023",
    },
    residencyRules: [
      "CBN: payment transaction data generated in Nigeria stays in Nigeria from 1 January 2027.",
      "NITDA National Digital Cloud Policy (2026): Level 3 stored in Nigeria, Level 4 hosted and processed in Nigeria; Level 2 abroad only with NITDA's authorisation.",
      "NITDA National Cloud Computing Guideline 2026, effective 1 January 2027.",
    ],
    promise: "Your data is encrypted, and ObeyMe is built to follow the rules of the NDPC, NITDA and the Central Bank of Nigeria.",
  },
  general: {
    id: "general",
    label: "General: the four data levels, for any country",
    country: "your country",
    inText: "In your country",
    outText: "Outside your country",
    dataCentre: "a data centre in your country",
    authority: "your regulator",
    authorisation: "written approval from your regulator or data protection officer",
    identifiers: "an ID, account or card number",
    currency: { code: "USD", symbol: "$", name: "dollars", locale: "en-US" },
    rules: {
      cloud: "Your organisation's data-location rules",
      payments: "Your organisation's payment approval rules",
      privacy: "Your country's data protection law",
    },
    residencyRules: [
      "Level 3 and Level 4 data is processed only on your own premises or in your country.",
      "Level 2 data goes abroad only with written approval, recorded against the provider.",
      "Check these rules against your own country's law with your data protection officer.",
    ],
    promise: "Your data is encrypted, every agent does only what a person allowed, and every decision is recorded as signed evidence.",
  },
};

export const PACK_IDS = Object.keys(PACKS) as Pack["id"][];

/** The rule pack this organisation chose. Nigeria is the default, as it was before packs existed. */
export function current(): Pack {
  let id: string = "ng";
  try { id = setting<string>("rules_pack", "ng"); } catch { /* no database yet: use the default */ }
  return PACKS[(id as Pack["id"])] ?? PACKS.ng;
}

/** The text for where a provider or installation processes data, in the chosen pack. */
export function placeText(loc: string): string {
  const p = current();
  return loc === "on_premises" ? "On your own premises" : loc === "nigeria" ? p.inText : loc === "outside" ? p.outText : loc;
}

/** Money in the chosen currency: "₦25,000" or "$25,000". */
export function money(n: number): string {
  const c = current().currency;
  return `${c.symbol}${n.toLocaleString(c.locale)}`;
}

/** What the browser needs to show the right words. */
export function publicPack() {
  const p = current();
  return { id: p.id, label: p.label, country: p.country, inText: p.inText, outText: p.outText, dataCentre: p.dataCentre, authority: p.authority, authorisation: p.authorisation, identifiers: p.identifiers, currency: p.currency, promise: p.promise, rules: p.rules, choices: PACK_IDS.map((id) => ({ id, label: PACKS[id].label })) };
}

/** "Outside Nigeria" becomes "outside Nigeria" inside a sentence; country names keep their capital. */
export const lc = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

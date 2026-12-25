/**
 * Where this ObeyMe installation itself runs.
 *
 * Every prompt passes through ObeyMe on its way to a model, so the server
 * ObeyMe runs on also handles the data. An installation outside the chosen
 * country (see packs.ts) may therefore carry only what may go abroad: Level 1,
 * or Level 2 with an authorisation. Anything higher is refused before it is
 * read further, whatever the providers allow.
 *
 *   OBEYME_LOCATION           on_premises | nigeria | outside   ("nigeria" means in the chosen country)
 *   OBEYME_PLACE              a description shown to people ("Lagos, Rack Centre LGS1")
 *   OBEYME_AUTHORISATION_REF  the authorisation for Level 2 outside the country
 *   OBEYME_DEMO=1             a demonstration with made-up data: all levels are
 *                             allowed, every screen says so, and every receipt is marked
 *
 * On Bash Cloud (detected by its persistent disk), the default is "outside",
 * because Bash Cloud runs in Johannesburg, South Africa, today. Set
 * OBEYME_LOCATION=nigeria once it runs in a Nigerian region.
 */
import * as packs from "./packs.ts";
const lc = packs.lc;

export type InstallLocation = "on_premises" | "nigeria" | "outside" | "unknown";

const raw = (process.env.OBEYME_LOCATION ?? "").trim();
const onBashCloud = !!(process.env.BASHCLOUD_DISK_PATH ?? "").trim();
export const location: InstallLocation = (["on_premises", "nigeria", "outside"].includes(raw) ? raw : onBashCloud ? "outside" : "unknown") as InstallLocation;
export const demo = process.env.OBEYME_DEMO === "1";
const ref = (process.env.OBEYME_AUTHORISATION_REF ?? "").trim();

export const place = (process.env.OBEYME_PLACE ?? "").trim() || (onBashCloud && !raw ? "Bash Cloud, Johannesburg, South Africa" : "");
export function placeText(l: InstallLocation): string {
  const p = packs.current();
  return l === "on_premises" ? "On the organisation's own premises" : l === "nigeria" ? `In ${p.dataCentre}` : l === "outside" ? p.outText : "Not stated (set OBEYME_LOCATION)";
}

/** The highest data level this installation may carry. */
export const maxLevel = demo ? 4 : location === "outside" ? (ref ? 2 : 1) : 4;

export function facts() {
  return { location, text: placeText(location), place, maxLevel, demo, authorisationRef: location === "outside" ? ref || null : null, onBashCloud };
}

/** Why a request at this level may not pass through this installation, or null. */
export function refuses(level: number): string | null {
  if (level <= maxLevel) return null;
  const p = packs.current();
  return `This ObeyMe installation runs ${lc(p.outText)}${place ? ` (${place})` : ""}, so it may only carry Level ${maxLevel} data. This request is Level ${level}. Run ObeyMe in ${p.country} or on your own premises for Level 3 and 4 data. Nothing was sent.`;
}

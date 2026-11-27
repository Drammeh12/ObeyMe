/**
 * Where this ObeyMe installation itself runs.
 *
 * Every prompt passes through ObeyMe on its way to a model, so the server
 * ObeyMe runs on also handles the data. An installation outside Nigeria may
 * therefore carry only what may go outside Nigeria: Level 1, or Level 2 with
 * NITDA's authorisation. Anything higher is refused before it is read further,
 * whatever the providers allow.
 *
 *   OBEYME_LOCATION           on_premises | nigeria | outside
 *   OBEYME_PLACE              a description shown to people ("Lagos, Rack Centre LGS1")
 *   OBEYME_AUTHORISATION_REF  NITDA authorisation for Level 2 outside Nigeria
 *   OBEYME_DEMO=1             a demonstration with made-up data: all levels are
 *                             allowed, every screen says so, and every receipt is marked
 *
 * On Bash Cloud (detected by its persistent disk), the default is "outside",
 * because Bash Cloud runs in Johannesburg, South Africa, today. Set
 * OBEYME_LOCATION=nigeria once it runs in a Nigerian region.
 */
export type InstallLocation = "on_premises" | "nigeria" | "outside" | "unknown";

const raw = (process.env.OBEYME_LOCATION ?? "").trim();
const onBashCloud = !!(process.env.BASHCLOUD_DISK_PATH ?? "").trim();
export const location: InstallLocation = (["on_premises", "nigeria", "outside"].includes(raw) ? raw : onBashCloud ? "outside" : "unknown") as InstallLocation;
export const demo = process.env.OBEYME_DEMO === "1";
const ref = (process.env.OBEYME_AUTHORISATION_REF ?? "").trim();

export const place = (process.env.OBEYME_PLACE ?? "").trim() || (onBashCloud && !raw ? "Bash Cloud, Johannesburg, South Africa" : "");
export const PLACE_TEXT: Record<InstallLocation, string> = {
  on_premises: "On the organisation's own premises",
  nigeria: "In a data centre in Nigeria",
  outside: "Outside Nigeria",
  unknown: "Not stated (set OBEYME_LOCATION)",
};

/** The highest data level this installation may carry. */
export const maxLevel = demo ? 4 : location === "outside" ? (ref ? 2 : 1) : 4;

export function facts() {
  return { location, text: PLACE_TEXT[location], place, maxLevel, demo, authorisationRef: location === "outside" ? ref || null : null, onBashCloud };
}

/** Why a request at this level may not pass through this installation, or null. */
export function refuses(level: number): string | null {
  if (level <= maxLevel) return null;
  return `This ObeyMe installation runs outside Nigeria${place ? ` (${place})` : ""}, so it may only carry Level ${maxLevel} data. This request is Level ${level}. Run ObeyMe in Nigeria or on your own premises for Level 3 and 4 data. Nothing was sent.`;
}

import type { Resolved } from "./LinkCard.tsx";

// Embeds inside embeds, as deep as this, are still drawn as editors; deeper ones as a preview.
export const MAX_EMBED_DEPTH = 4;

// How a page embed is drawn:
// - "synced": the whole page, edited in place (an embed in an editor);
// - "readonly": a section (`#heading`, `#^block`), or anywhere without an editor to draw it in;
// - "self": a page it is drawn inside (A shows B, which shows A), never drawn again;
// - "unavailable": the page is in the trash or not readable here (nothing about it is shown);
// - "missing": no page has that name; "loading": not known yet.
export type EmbedView = "synced" | "readonly" | "self" | "unavailable" | "missing" | "loading";

export function embedView(
  resolved: Resolved,
  part: { heading: string | null; blockId: string | null },
  host: { within: readonly string[] } | undefined,
): EmbedView {
  if (resolved.state === "loading") return "loading";
  if (resolved.state === "missing") return resolved.elsewhere ? "unavailable" : "missing";
  if (host?.within.includes(resolved.id)) return "self";
  const whole = !part.heading && !part.blockId;
  return whole && host && host.within.length <= MAX_EMBED_DEPTH ? "synced" : "readonly";
}

import {
  DOODLE_VIEW_BOX,
  doodlePaths,
  doodleStrokeWidth,
  MARK_PATH,
  parseDoodleIcon,
} from "@lydie/ui";
import type { DoodleColor } from "@lydie/ui";

// The browser tab's icon for a page: the Lydie icon (`apps/web/public/favicon.svg`) with what the
// page is in a cut-out at the bottom right, as an agent's avatar carries its person. Literal
// colours: a favicon sees neither our stylesheet nor the app's theme. The mark follows the browser's
// colour scheme (black, or white in dark); the badge has to show on a light and a dark tab strip.

// What sits in the corner: the page's own icon (an emoji or a doodle), else what kind of page it is.
export type FaviconBadge = { icon: string } | "page" | "collection";

// The badge's centre and radius in the 100 box, and the gap cut round it. It is large because it is
// seen at 16 px, and the Lydie icon is a little smaller than the box so that the band across the
// mark stays clear of it.
const CENTRE = 73;
const RADIUS = 27;
const GAP = 5;
const LYDIE_SCALE = 0.88;

const PAPER = "#fffefc";
const INK = "#57534e";
// Paper on a white tab would have no edge.
const EDGE = `stroke="${INK}" stroke-opacity="0.4" stroke-width="3"`;

// `DOODLE_COLORS` on paper.
const DOODLE_INK: Record<DoodleColor, string> = {
  gray: INK,
  brown: "#9a6b43",
  orange: "#f97316",
  yellow: "#f59e0b",
  green: "#16a34a",
  blue: "#2563eb",
  purple: "#9333ea",
  pink: "#ec4899",
  red: "#ef4444",
};

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

// An icon can be any short text; one character of it is what fits.
function firstCharacter(text: string): string {
  const [first] = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text);
  return first?.segment ?? "";
}

const escapeXml = (text: string) => text.replace(/[&<>]/g, (c) => ESCAPES[c]!);

const disc = `<circle cx="${CENTRE}" cy="${CENTRE}" r="${RADIUS - 1.5}" fill="${PAPER}" ${EDGE}/>`;

function badgeMarkup(badge: FaviconBadge): string {
  if (badge === "page") {
    return (
      `<rect x="52" y="46" width="44" height="52" rx="8" fill="${PAPER}" ${EDGE}/>` +
      `<path d="M62 60H86M62 73H86M62 86H76" stroke="${INK}" stroke-width="6.5" stroke-linecap="round"/>`
    );
  }
  if (badge === "collection") {
    return (
      `<rect x="49.5" y="51.5" width="49" height="45" rx="7" fill="${PAPER}" ${EDGE}/>` +
      `<path d="M48 64V58a8 8 0 0 1 8-8H92a8 8 0 0 1 8 8V64Z" fill="${INK}"/>` +
      `<path d="M48 81H100M66 64V98" stroke="${INK}" stroke-width="5.5"/>`
    );
  }
  const doodle = parseDoodleIcon(badge.icon);
  if (doodle) {
    const { paths, transform } = doodlePaths(doodle.doodle);
    const size = RADIUS * 1.66;
    const at = CENTRE - size / 2;
    return (
      disc +
      `<svg x="${at}" y="${at}" width="${size}" height="${size}" viewBox="${DOODLE_VIEW_BOX}">` +
      `<g transform="${transform}" fill="none" stroke="${DOODLE_INK[doodle.color]}" stroke-width="${doodleStrokeWidth(10).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round">` +
      paths.map((d) => `<path d="${d}"/>`).join("") +
      `</g></svg>`
    );
  }
  // An emoji stands on its own; a letter needs the paper to show on a dark tab strip.
  const character = firstCharacter(badge.icon);
  const emoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(character);
  return `${emoji ? "" : disc}<text x="${CENTRE}" y="${CENTRE}" dy=".36em" font-size="${emoji ? 52 : 40}" text-anchor="middle" font-family="'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif" fill="${INK}">${escapeXml(character)}</text>`;
}

// The cut-out follows the badge: its outline, wider by the gap.
function cutMarkup(badge: FaviconBadge): string {
  if (badge === "page") return `<rect x="47" y="41" width="54" height="64" rx="13"/>`;
  if (badge === "collection") return `<rect x="43" y="45" width="62" height="58" rx="13"/>`;
  return `<circle cx="${CENTRE}" cy="${CENTRE}" r="${RADIUS + GAP}"/>`;
}

export function faviconSvg(badge: FaviconBadge): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">` +
    `<style>.mark{fill:#000}@media (prefers-color-scheme:dark){.mark{fill:#fff}}</style>` +
    `<mask id="cut"><rect width="100" height="100" fill="#fff"/>${cutMarkup(badge)}</mask>` +
    `<g mask="url(#cut)"><g transform="scale(${LYDIE_SCALE})">` +
    `<path class="mark" d="${MARK_PATH}"/></g></g>` +
    `${badgeMarkup(badge)}</svg>`
  );
}

export function faviconUrl(badge: FaviconBadge): string {
  return `data:image/svg+xml,${encodeURIComponent(faviconSvg(badge))}`;
}

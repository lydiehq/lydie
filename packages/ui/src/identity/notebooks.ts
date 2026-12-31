import { MARK_PATH, SQUIRCLE_PATH } from "./cut";

// A place's picture as a notebook that fills the squircle, seen a little from above: a matte cover
// sewn round the edge, an emblem pressed into the middle, a spine crease and an elastic band, and
// the pages showing under the cover's bottom edge. It is a
// picture, so its colours are literal and the same in both themes, and it is drawn as one static
// SVG with nothing to compute when shown: an `<img>` the browser draws once and keeps.

export const NOTEBOOK_COVERS = [
  { id: "ink", name: "Ink", color: "#2b2e36" },
  { id: "navy", name: "Navy", color: "#2f4f8a" },
  { id: "forest", name: "Forest", color: "#2f6b53" },
  { id: "oxblood", name: "Oxblood", color: "#8c333d" },
  { id: "terracotta", name: "Terracotta", color: "#d0643f" },
  { id: "mustard", name: "Mustard", color: "#e0a93a" },
  { id: "sky", name: "Sky", color: "#5b9bd5" },
  { id: "lilac", name: "Lilac", color: "#8f7bd0" },
  { id: "rose", name: "Rose", color: "#e07f93" },
  { id: "sand", name: "Sand", color: "#d8c6a3" },
] as const;

// `color: null` is the cover's own colour, deeper.
export const NOTEBOOK_BANDS = [
  { id: "match", name: "Matching", color: null },
  { id: "black", name: "Black", color: "#1f2024" },
  { id: "cream", name: "Cream", color: "#eadfc8" },
  { id: "red", name: "Red", color: "#c9463d" },
  { id: "yellow", name: "Yellow", color: "#e0a93a" },
  { id: "green", name: "Green", color: "#3f8a68" },
  { id: "blue", name: "Blue", color: "#3f6fc0" },
  { id: "pink", name: "Pink", color: "#e07f93" },
] as const;

export type NotebookLook = {
  cover: string;
  band: string;
  // An icon from a set, as page icons name them without a colour ("mingcute:pizza"); null is
  // Lydie's mark.
  emblem: string | null;
};

// FNV-1a: the same seed always gets the same cover.
export function notebookLookFor(seed: string): NotebookLook {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return {
    cover: NOTEBOOK_COVERS[(h >>> 0) % NOTEBOOK_COVERS.length]!.id,
    band: "match",
    emblem: null,
  };
}

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as [
    number,
    number,
    number,
  ];
}

function mix(hex: string, towards: number, amount: number): string {
  return `#${channels(hex)
    .map((c) =>
      Math.round(c + (towards - c) * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

const shade = (hex: string, percent: number) => mix(hex, 0, percent / 100);
const tint = (hex: string, percent: number) => mix(hex, 255, percent / 100);

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// The cover takes the squircle's top 93 %: the notebook is seen a little from above, and its pages
// and back cover show under the cover's bottom edge. ROUND undoes the squash for the emblem.
const COVER = "scale(1 .93)";
const ROUND = "translate(0 50) scale(1 1.0753) translate(0 -50)";
const STITCH = "translate(50 50) scale(.915) translate(-50 -50)";
const MARK = "translate(50 50) scale(.38) translate(-50 -50)";
// A set's icons are drawn in a 24 box.
const ICON = "translate(50 50) scale(2) translate(-12 -12)";
const PREFIX = "data:image/svg+xml,";
const EMBLEM = /^[a-z0-9]+:[a-z0-9-]+$/;

function emblemOf(
  look: NotebookLook,
  body: string | null | undefined,
  fill: string,
  shine: number,
): string {
  const draw = (color: string, extra: string) =>
    look.emblem && body
      ? `<g transform="${ICON}" fill="${color}" color="${color}"${extra}>${body}</g>`
      : `<path d="${MARK_PATH}" transform="${MARK}" fill="${color}"${extra}/>`;
  return `<g class="t" transform="translate(.5 .8)">${draw("#fff", ` opacity="${shine}"`)}</g>${draw(fill, ' class="m"')}`;
}

// Shown under 32 px (a media query on the picture's own size), the notebook leaves out what would
// only be noise there (class `t`: the stitching, the lines between pages, the emblem's lit edge)
// and draws its emblem larger and deeper (`e`, `m`), so the sidebar's 20 px picture reads as a
// cover with a mark on it.
// The notebook as SVG. `emblemBody` is the drawing of `look.emblem` (a set icon's body); without
// it the mark is drawn.
export function notebookSvg(look: NotebookLook, emblemBody?: string | null): string {
  const cover = (NOTEBOOK_COVERS.find((c) => c.id === look.cover) ?? NOTEBOOK_COVERS[0]).color;
  const picked = NOTEBOOK_BANDS.find((b) => b.id === look.band)?.color ?? null;
  const light = luminance(cover) > 0.4;
  // A band as light or as dark as its cover would not show on it: it is drawn deeper.
  const band =
    picked && Math.abs(luminance(picked) - luminance(cover)) < 0.25 ? shade(picked, 30) : picked;
  const thread = light ? shade(cover, 30) : "#efe6d0";
  const [edge, middle] = band
    ? [shade(band, 24), tint(band, 8)]
    : [shade(cover, 34), shade(cover, 18)];
  const meta = [look.cover, look.band, look.emblem && EMBLEM.test(look.emblem) ? look.emblem : ""];
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-notebook="${meta.join("|")}">` +
    `<style>@media (max-width:31px){.t{display:none}.e{transform:scale(1.35);transform-origin:50px 50px}.m{fill:${shade(cover, light ? 42 : 52)}}}</style><defs><clipPath id="s"><path d="${SQUIRCLE_PATH}"/></clipPath>` +
    `<linearGradient id="c" x2="0" y2="1"><stop stop-color="${tint(cover, 3)}"/><stop offset="1" stop-color="${shade(cover, 8)}"/></linearGradient>` +
    `<linearGradient id="b"><stop stop-color="${edge}"/><stop offset=".5" stop-color="${middle}"/><stop offset="1" stop-color="${edge}"/></linearGradient>` +
    `<linearGradient id="k"><stop stop-opacity="${light ? 0.12 : 0.2}"/><stop offset="1" stop-opacity="0"/></linearGradient>` +
    `<pattern id="r" width="2" height="1.7" patternUnits="userSpaceOnUse"><rect width="2" height=".55" fill-opacity="${light ? 0.06 : 0.1}"/></pattern></defs>` +
    `<g clip-path="url(#s)"><rect width="100" height="100" fill="${shade(cover, 42)}"/>` +
    `<path d="${SQUIRCLE_PATH}" transform="scale(1 .986)" fill="#efe8d8"/>` +
    `<g class="t" fill="none" stroke="#000" stroke-opacity=".16" stroke-width=".5"><path d="${SQUIRCLE_PATH}" transform="scale(1 .95)"/><path d="${SQUIRCLE_PATH}" transform="scale(1 .968)"/></g>` +
    `<path d="${SQUIRCLE_PATH}" transform="translate(0 1) ${COVER}" opacity=".3"/>` +
    `<g transform="${COVER}" clip-path="url(#s)"><rect width="100" height="100" fill="url(#c)"/>` +
    `<rect width="15" height="100" fill-opacity=".13"/><rect x="15" width="1" height="100" fill-opacity=".26"/>` +
    `<rect class="t" x="16" width=".8" height="100" fill="#fff" fill-opacity=".14"/>` +
    `<g class="t" fill="none" stroke-dasharray="3 2.6" stroke-linecap="round">` +
    `<path d="${SQUIRCLE_PATH}" transform="translate(0 .6) ${STITCH}" stroke="#000" opacity=".2"/>` +
    `<path d="${SQUIRCLE_PATH}" transform="${STITCH}" stroke="${thread}" opacity=".6"/></g>` +
    `<g transform="${ROUND}"><g class="e">${emblemOf(look, emblemBody, shade(cover, light ? 20 : 30), light ? 0.55 : 0.2)}</g></g>` +
    `<rect x="79" width="1" height="100" fill-opacity=".1"/><rect x="86" width="3.2" height="100" fill="url(#k)"/>` +
    `<rect x="80" width="6" height="100" fill="url(#b)"/><rect x="80" width="6" height="100" fill="url(#r)"/></g>` +
    `<rect x="80" y="91" width="6" height="9" fill="url(#b)"/><rect x="80" y="92.5" width="6" height="7.5" opacity=".22"/></g>` +
    `<path d="${SQUIRCLE_PATH}" fill="none" stroke="#000" stroke-opacity=".14" vector-effect="non-scaling-stroke"/></svg>`
  );
}

const images = new Map<string, string>();

// The notebook as a picture: an SVG data: URL, to show in an `<img>` or save as a place's image.
// One string per look, built once.
export function notebookImage(look: NotebookLook, emblemBody?: string | null): string {
  const drawn = look.emblem && emblemBody ? look.emblem : "";
  const key = `${look.cover}|${look.band}|${drawn}`;
  const known = images.get(key);
  if (known) return known;
  const image = PREFIX + encodeURIComponent(notebookSvg(look, emblemBody));
  images.set(key, image);
  return image;
}

// Whether a saved picture is one of ours, without reading its look. Such a picture is a squircle
// already and leaves its stitching out when shown small (a media query on its own size), so it is
// shown in an `<img>` as it is.
export function isNotebookImage(image: string | null | undefined): image is string {
  return !!image?.startsWith(PREFIX) && image.slice(0, 400).includes("data-notebook");
}

// The look a saved picture was made from; null for any other picture.
export function parseNotebookImage(image: string | null | undefined): NotebookLook | null {
  if (!image?.startsWith(PREFIX)) return null;
  let head: string;
  try {
    head = decodeURIComponent(image.slice(PREFIX.length, PREFIX.length + 600));
  } catch {
    // The cut may fall inside an escape; the attribute is well before it.
    head = decodeURIComponent(image.slice(PREFIX.length, PREFIX.length + 300));
  }
  const meta = /data-notebook="([^"]*)"/.exec(head)?.[1]?.split("|");
  if (!meta) return null;
  const [cover = "", band = "", emblem = ""] = meta;
  if (!NOTEBOOK_COVERS.some((c) => c.id === cover)) return null;
  return {
    cover,
    band: NOTEBOOK_BANDS.some((b) => b.id === band) ? band : "match",
    emblem: EMBLEM.test(emblem) ? emblem : null,
  };
}

import { absoluteUrl } from "./urls.ts";

// Wide enough for any screen a note is read on; past it, a candidate is only a bigger download.
const MAX_WIDTH = 2000;

// Where lazy-loading scripts keep the real image until it scrolls into view, likeliest first.
const LAZY_SRCSET = ["data-srcset", "data-lazy-srcset"];
const LAZY_SRC = [
  "data-src",
  "data-lazy-src",
  "data-original",
  "data-url",
  "data-hi-res-src",
  "data-full-src",
];

// A file name ending in one of these words ("blank.gif", "lazy-placeholder.png", "spacer_1x1.gif").
const PLACEHOLDER_NAME =
  /(?:^|[/_.-])(?:blank|spacer|placeholder|lazy|lazyload|loading|transparent|1x1|empty|dummy)(?:[_-]?\d+(?:x\d+)?)?\.(?:gif|png|svg|jpe?g|webp)$/i;

export function isPlaceholder(src: string): boolean {
  const value = src.trim();
  if (!value || value === "about:blank" || value.startsWith("data:")) return true;
  let path = value;
  try {
    path = new URL(value, "https://x.invalid/").pathname;
  } catch {
    // Not a URL: judge the string itself.
  }
  return PLACEHOLDER_NAME.test(path);
}

type Candidate = { url: string; width?: number; density?: number };

// The HTML spec's srcset parsing, reduced to what picking one image needs: a URL runs to the next
// whitespace (so CDN URLs with commas in them survive), then descriptors run to the next comma.
export function parseSrcset(srcset: string): Candidate[] {
  const out: Candidate[] = [];
  let i = 0;
  while (i < srcset.length) {
    while (i < srcset.length && /[\s,]/.test(srcset[i] ?? "")) i++;
    if (i >= srcset.length) break;
    const start = i;
    while (i < srcset.length && !/\s/.test(srcset[i] ?? "")) i++;
    let url = srcset.slice(start, i);
    let descriptor = "";
    if (url.endsWith(",")) {
      url = url.replace(/,+$/, "");
    } else {
      const from = i;
      let depth = 0;
      while (i < srcset.length) {
        const c = srcset[i];
        if (c === "(") depth++;
        else if (c === ")") depth--;
        else if (c === "," && depth <= 0) break;
        i++;
      }
      descriptor = srcset.slice(from, i).trim();
      i++;
    }
    if (!url || isPlaceholder(url)) continue;
    const w = /^(\d+)w$/.exec(descriptor);
    const x = /^(\d+(?:\.\d+)?)x$/.exec(descriptor);
    out.push(w ? { url, width: Number(w[1]) } : { url, density: x ? Number(x[1]) : 1 });
  }
  return out;
}

// The widest candidate up to MAX_WIDTH (the narrowest above it when all are wider), or the
// highest density.
export function bestCandidate(candidates: Candidate[]): string {
  const sized = candidates.filter((c) => c.width !== undefined);
  if (sized.length > 0) {
    const fits = sized.filter((c) => (c.width ?? 0) <= MAX_WIDTH);
    const pick = fits.length
      ? fits.reduce((a, b) => ((b.width ?? 0) > (a.width ?? 0) ? b : a))
      : sized.reduce((a, b) => ((b.width ?? 0) < (a.width ?? 0) ? b : a));
    return pick.url;
  }
  const best = candidates.reduce<Candidate | null>(
    (a, b) => (!a || (b.density ?? 1) > (a.density ?? 1) ? b : a),
    null,
  );
  return best?.url ?? "";
}

function attr(el: Element, names: string[]): string {
  for (const name of names) {
    const value = el.getAttribute(name)?.trim();
    if (value) return value;
  }
  return "";
}

function sourceOf(img: Element): string {
  const sets: string[] = [attr(img, LAZY_SRCSET), img.getAttribute("srcset") ?? ""];
  const picture = img.parentElement?.localName === "picture" ? img.parentElement : null;
  if (picture) {
    for (const source of picture.querySelectorAll(":scope > source")) {
      sets.push(attr(source, LAZY_SRCSET) || (source.getAttribute("srcset") ?? ""));
    }
  }
  const fromSets = bestCandidate(sets.flatMap(parseSrcset));
  if (fromSets) return fromSets;
  for (const value of [attr(img, LAZY_SRC), img.getAttribute("src") ?? ""]) {
    if (value && !isPlaceholder(value)) return value;
  }
  return "";
}

// One full-size, absolute `src` per image, decided here because the page's own markup knows
// best: Defuddle only promotes some lazy attributes, and keeps the smallest `src`.
export function resolveImages(root: ParentNode, base: string): void {
  for (const img of root.querySelectorAll("img")) {
    const src = sourceOf(img);
    // Nothing better than a placeholder: leave it for Defuddle (a <noscript> copy, or dropping it).
    if (!src) continue;
    img.setAttribute("src", absoluteUrl(src, base));
    img.removeAttribute("srcset");
    for (const name of [...LAZY_SRCSET, ...LAZY_SRC]) img.removeAttribute(name);
    const picture = img.parentElement?.localName === "picture" ? img.parentElement : null;
    if (picture) for (const source of picture.querySelectorAll(":scope > source")) source.remove();
  }
}

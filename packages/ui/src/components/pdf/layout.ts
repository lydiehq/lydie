// The pure parts of the PDF viewer, tested without a DOM.

// The page that fills the middle of the viewport: the last one whose top is above it. `tops` are
// the pages' offsets in the scroll container, in order. 1-based.
export function pageAt(tops: readonly number[], scrollTop: number, viewportHeight: number): number {
  const middle = scrollTop + viewportHeight / 2;
  let page = 1;
  for (let i = 0; i < tops.length; i++) {
    if (tops[i]! <= middle) page = i + 1;
    else break;
  }
  return page;
}

// The scale that draws a page `pageWidth` points wide at `cssWidth` CSS pixels on this screen,
// capped so a very wide viewer on a dense screen does not allocate a huge canvas.
export function renderScale(pageWidth: number, cssWidth: number, pixelRatio: number): number {
  if (pageWidth <= 0 || cssWidth <= 0) return 1;
  return Math.min((cssWidth * Math.max(1, pixelRatio)) / pageWidth, 4);
}

// An embedded PDF's fragment is Obsidian's: `page=3`, `height=400`, or both joined by `&`
// (`![[spec.pdf#page=3&height=400]]`).
function fragmentParts(fragment: string | null): string[] {
  return (fragment ?? "").split("&").filter((part) => part.trim() !== "");
}

function partNamed(part: string, name: string): string | null {
  const eq = part.indexOf("=");
  if (eq === -1 || part.slice(0, eq).trim().toLowerCase() !== name) return null;
  return part.slice(eq + 1).trim();
}

function numberIn(fragment: string | null, name: string): number | null {
  for (const part of fragmentParts(fragment)) {
    const value = partNamed(part, name);
    if (value !== null) return /^\d{1,6}$/.test(value) ? Number(value) : null;
  }
  return null;
}

// `#page=3`, the page to open the PDF at, clamped to the document.
export function pageFromFragment(fragment: string | null, pages?: number): number | null {
  const found = numberIn(fragment, "page");
  if (found === null) return null;
  const page = Math.max(1, found);
  return pages ? Math.min(page, pages) : page;
}

// `#height=400`, the viewer's height in pixels.
export function heightFromFragment(fragment: string | null): number | null {
  const height = numberIn(fragment, "height");
  return height ? height : null;
}

// The fragment with `height` in place of the one it had (or after the rest), or without it for
// null. Null when nothing is left, so an embed without a height is written as it was.
export function withPdfHeight(fragment: string | null, height: number | null): string | null {
  const parts = fragmentParts(fragment);
  const at = parts.findIndex((part) => partNamed(part, "height") !== null);
  const rest = parts.filter((part) => partNamed(part, "height") === null);
  if (height !== null) rest.splice(at === -1 ? rest.length : at, 0, `height=${Math.round(height)}`);
  return rest.length ? rest.join("&") : null;
}

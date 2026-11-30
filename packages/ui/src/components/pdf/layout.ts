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

// `#page=3` in an embed (Obsidian's syntax for opening a PDF at a page), clamped to the document.
export function pageFromFragment(fragment: string | null, pages?: number): number | null {
  const match = fragment?.match(/^page=(\d+)$/i);
  if (!match) return null;
  const page = Math.max(1, Number(match[1]));
  return pages ? Math.min(page, pages) : page;
}

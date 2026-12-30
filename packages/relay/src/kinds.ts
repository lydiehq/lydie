export const LEVELS = ["none", "view", "comment", "edit", "full"] as const;
export type Level = (typeof LEVELS)[number];

export function atLeast(level: Level, needed: Level): boolean {
  return LEVELS.indexOf(level) >= LEVELS.indexOf(needed);
}

// `page`: whose access decides. `write`: the level it takes to write this document. `log`: the
// document is a list of records the relay stamps, not a Yjs document.
export type Kind = { page: string; write: Level; log: boolean };

const THREADS = "threads:";
// Ids become object keys in the relay's store.
const PAGE_ID = /^[\w-]{1,128}$/;

export const threadsOf = (page: string): string => `${THREADS}${page}`;

// Every document that belongs to a page.
export const docsOf = (page: string): string[] => [page, threadsOf(page)];

// A bare id is the page itself, so a keystroke carries no prefix. An id with a prefix that is not
// known here has no kind and is refused: guessing would give it the wrong level.
export function kindOf(doc: string): Kind | null {
  const threads = doc.startsWith(THREADS);
  const page = threads ? doc.slice(THREADS.length) : doc;
  if (!PAGE_ID.test(page)) return null;
  return { page, write: threads ? "comment" : "edit", log: threads };
}

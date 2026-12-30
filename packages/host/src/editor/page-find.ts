// Find in the open page: what its bar shows, and which pages on screen can be searched.
import type { FindReport } from "./editor-tools.ts";

export type FindState =
  | { kind: "closed" }
  // `found` is null until the editor has answered for this query.
  | { kind: "open"; query: string; found: { count: number; current: number } | null };

export type FindEvent =
  | { type: "open" }
  | { type: "typed"; query: string }
  | { type: "told"; report: FindReport }
  | { type: "close" };

export const FIND_CLOSED: FindState = { kind: "closed" };

export function findReducer(state: FindState, event: FindEvent): FindState {
  if (event.type === "open")
    return state.kind === "open" ? state : { kind: "open", query: "", found: null };
  if (state.kind === "closed") return state;
  switch (event.type) {
    case "close":
      return FIND_CLOSED;
    case "typed":
      return event.query === state.query
        ? state
        : { kind: "open", query: event.query, found: null };
    case "told": {
      const { report } = event;
      if (!report) return state.query ? FIND_CLOSED : state;
      // The answer to what was typed before.
      if (report.query !== state.query) return state;
      return { ...state, found: { count: report.count, current: report.current } };
    }
  }
}

export function findWords(state: FindState): string {
  if (state.kind === "closed" || !state.query || !state.found) return "";
  const { count, current } = state.found;
  return count === 0 ? "Not found" : `${current + 1} of ${count}`;
}

export const canStep = (state: FindState): boolean =>
  state.kind === "open" && state.found !== null && state.found.count > 0;

type Findable = { can: () => boolean; open: () => void };

// The page menu is a screen of its own over the page: this is how it reaches the bar.
export function createFindable() {
  const pages = new Map<string, Findable>();
  return {
    add(documentId: string, page: Findable): () => void {
      pages.set(documentId, page);
      return () => {
        if (pages.get(documentId) === page) pages.delete(documentId);
      };
    },
    has: (documentId: string) => pages.get(documentId)?.can() ?? false,
    open: (documentId: string) => pages.get(documentId)?.open(),
  };
}

export const findable = createFindable();

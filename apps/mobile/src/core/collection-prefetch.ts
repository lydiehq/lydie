// Longer than the rows of a flick take to pass.
const REST_MS = 250;

export type RowPrefetch = {
  // The pages on screen now, first the likeliest to be opened.
  show(ids: readonly string[]): void;
  close(): void;
};

// Has the text of the rows on screen fetched once the scroll rests: a workspace fetches only so many.
export function createRowPrefetch(fetch: (ids: readonly string[]) => void): RowPrefetch {
  let shown = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    show(ids) {
      const next = ids.join();
      if (next === shown) return;
      shown = next;
      clearTimeout(timer);
      if (ids.length > 0) timer = setTimeout(() => fetch(ids), REST_MS);
    },
    close: () => clearTimeout(timer),
  };
}

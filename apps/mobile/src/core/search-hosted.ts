// Search in a hosted workspace: what this phone knows at once, then what the server finds in the pages'
// text. Free of React Native.
import type { SearchHit } from "@lydie/contract";

import type { Core } from "./core-host";
import { findPages } from "./find-pages";
import type { FoundPage } from "./find-pages";

// Every letter typed is a search of its own: only the one the person stops at goes to the server.
const DELAY_MS = 200;
const MAX_QUERY = 500;

export type HostedSearch = { text: string; pages: FoundPage[]; isDone: boolean };

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("Not wanted any more"));
    });
  });

// Titles first, then text. A title that only resembles the words (which is found when none has them, and
// has a score above zero) comes after a text that has them.
function together(titles: readonly SearchHit[], texts: readonly SearchHit[]): SearchHit[] {
  const isGuess = (titles[0]?.score ?? 0) > 0;
  const seen = new Set<string>();
  return (isGuess ? [...texts, ...titles] : [...titles, ...texts]).filter(
    ({ id }) => !seen.has(id) && seen.add(id),
  );
}

type FindCore = Parameters<typeof findPages>[0] & Pick<Core, "hosted">;

// Rows that show stay where they are: a later answer only adds rows under them.
export async function searchHosted(
  core: FindCore,
  text: string,
  signal: AbortSignal,
  onFound: (found: HostedSearch) => void,
  delayMs = DELAY_MS,
): Promise<void> {
  const { hosted, store } = core;
  let pages: FoundPage[] = [];
  const say = (isDone: boolean) => {
    if (!signal.aborted) onFound({ text, pages, isDone });
  };
  const asking: FindCore = {
    workspaceId: core.workspaceId,
    tree: core.tree,
    store: Object.assign(Object.create(store) as typeof store, {
      async search(...args: Parameters<typeof store.search>) {
        const [titles, texts] = await Promise.all([
          store.search(...args),
          // The titles stand without it.
          hosted?.searchHere(text, args[2]?.limit ?? 20).catch(() => []) ?? [],
        ]);
        return together(titles, texts);
      },
    }),
    hosted: hosted && {
      ...hosted,
      async search(_, limit) {
        await wait(delayMs, signal);
        signal.throwIfAborted();
        return hosted.search(text.trim().slice(0, MAX_QUERY), limit, signal);
      },
    },
  };
  await findPages(asking, text, (found) => {
    pages = found;
    say(!hosted);
  });
  if (hosted) say(true);
}

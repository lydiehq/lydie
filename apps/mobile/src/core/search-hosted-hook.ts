import { useEffect, useState } from "react";

import { pagesToJumpTo } from "./find-pages";
import { useCore } from "./react";
import { searchHosted } from "./search-hosted";
import type { HostedSearch } from "./search-hosted";

// The pages to list for what is in the search field, in any workspace; without a word typed, those to
// jump back to. Null before the first answer. The last answer stays while the next is read: `text` says
// which it is for. `isDone` is false while the server may still add to it, so "nothing found" waits.
export function useHostedSearch(text: string): HostedSearch | null {
  const core = useCore();
  const [found, setFound] = useState<HostedSearch | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const show = (next: HostedSearch) => {
      if (!signal.aborted) setFound(next);
    };
    const finding = text
      ? searchHosted(core, text, signal, show)
      : pagesToJumpTo(core).then((pages) => show({ text, pages, isDone: true }));
    finding.catch((error: unknown) => {
      if (signal.aborted) return;
      console.error("Search failed", error);
      show({ text, pages: [], isDone: true });
    });
    return () => controller.abort();
  }, [core, text]);
  return found;
}

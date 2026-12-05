import { useEffect, useState } from "react";

import type { PageData } from "../page/extract.ts";

// The page as read, then as it settles (a video's transcript arriving).
export function useSettledPage(initial: PageData, settled: Promise<PageData>) {
  const [page, setPage] = useState<PageData | null>(null);
  useEffect(() => {
    let live = true;
    void settled.then((next) => {
      if (live) setPage(next);
    });
    return () => {
      live = false;
    };
  }, [settled]);
  return { page: page ?? initial, pending: page === null };
}

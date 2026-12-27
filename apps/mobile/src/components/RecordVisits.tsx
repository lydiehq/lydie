import { usePathname } from "expo-router";
import { useEffect } from "react";

import { useCore } from "@/core/react";

// The slide to the page is over by then: Home, under it, draws its list again.
const SETTLED_MS = 700;

// Remembers the pages that are opened, however they are: from a list, a link or another app.
export function RecordVisits() {
  const { tree } = useCore();
  const id = /^\/(?:d|cloud)\/([^/]+)$/.exec(usePathname())?.[1];
  useEffect(() => {
    if (!id) return;
    const timer = setTimeout(() => tree.visited(id), SETTLED_MS);
    return () => clearTimeout(timer);
  }, [tree, id]);
  return null;
}

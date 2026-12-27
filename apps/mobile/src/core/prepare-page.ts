import { queries } from "@lydie/store";

import type { Core } from "./core-host";

// Starts reading all that a page's screen waits for before it draws, one after the other only where
// one says what the next is.
export function preparePage({ live, hosted }: Pick<Core, "live" | "hosted">, id: string): void {
  hosted?.prepare(id);
  live.definition(id);
  if (hosted) live.get(queries.myAccess(id));
  const page = live.get(queries.getDoc(id));
  const readParent = () => {
    const { data, isLoading } = page.getSnapshot();
    if (isLoading) return false;
    const parentId = data[0]?.document.parentId;
    if (parentId) live.definition(parentId);
    return true;
  };
  if (readParent()) return;
  let off = () => {};
  off = page.subscribe(() => {
    if (readParent()) off();
  });
}

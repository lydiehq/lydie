// What the collection screen tells the dev-only probe (collection-probe.ts), which is the only
// thing that sets `globalThis.__collectionProbe`. Without it these hooks do nothing.
import type { DatabaseView } from "@lydie/contract";

export type CollectionProbeHooks = {
  screen(screen: {
    view: DatabaseView;
    choose: (viewId: string) => void;
    newRow: () => void;
  }): void;
  // The list as it is drawn: a group as "# key", a row by its title, null for one not read yet.
  list(list: { viewId: string; isLoading: boolean; lines: (string | null)[] }): void;
};

export function collectionProbeHooks(): CollectionProbeHooks | undefined {
  return (globalThis as { __collectionProbe?: CollectionProbeHooks }).__collectionProbe;
}

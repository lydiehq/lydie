// The panel (and the shared value editors it uses) is a chunk of its own, fetched at idle after
// start; the editor does not wait for it.
import { lazyComponent } from "@lydie/plugin-api";
import type { DocumentSlotProps } from "@lydie/plugin-api";

export const LazyPropertiesPanel = lazyComponent<DocumentSlotProps>(() =>
  import("./PropertiesPanel.tsx").then((m) => m.PropertiesPanel),
);

export function preloadPropertiesPanel() {
  const idle =
    (globalThis as { requestIdleCallback?: (fn: () => void) => void }).requestIdleCallback ??
    ((fn: () => void) => setTimeout(fn, 1500));
  idle(() => void LazyPropertiesPanel.preload());
}

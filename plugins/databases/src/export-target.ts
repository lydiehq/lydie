// What "Export view as CSV" from the command palette exports: the view a tab's collection shows
// (tab state the command cannot read), registered by its screen while it is mounted. Kept out
// of the screen's lazy chunk, which the command must not load.
const targets = new Map<string, () => Promise<void>>();

export function setExportTarget(tabId: string, run: () => Promise<void>): () => void {
  targets.set(tabId, run);
  return () => {
    if (targets.get(tabId) === run) targets.delete(tabId);
  };
}

export const hasOpenView = (tabId: string | null) => tabId !== null && targets.has(tabId);

export async function exportOpenView(tabId: string | null): Promise<void> {
  if (tabId !== null) await targets.get(tabId)?.();
}

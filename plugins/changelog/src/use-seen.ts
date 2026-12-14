import { useApp, useDeviceSetting } from "@lydie/plugin-api";

import { changelogEntries } from "./entries/index.ts";
import { hasUnseen, markSeen, SEEN_KEY } from "./seen.ts";

// Whether a change came out since this device last opened the changelog, and a way to mark it seen.
export function useUnseen(): [unseen: boolean, markSeen: () => void] {
  const app = useApp();
  const [seen] = useDeviceSetting<string | null>(SEEN_KEY, null);
  return [hasUnseen(changelogEntries, seen), () => markSeen(app.storage, changelogEntries)];
}

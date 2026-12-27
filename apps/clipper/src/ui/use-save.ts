import { useEffect, useState } from "react";

import type { SaveMessage, SaveRecord, SaveStateMessage } from "./save-job.ts";
import { saveKey } from "./save-job.ts";
import type { OpenTab } from "./tab.ts";

export type TabSave = {
  // This tab's save as far as it got; undefined until the worker has answered.
  record: SaveRecord | null | undefined;
  // It was started from this popup, not found when it opened.
  startedHere: boolean;
  start(message: Omit<SaveMessage, "type" | "id" | "tabId" | "url">): void;
  // Forgets it, to clip the page again.
  clear(): void;
};

const UNANSWERED = "The clipper didn’t start saving. Try again.";

// The service worker saves (`save-job.ts`); this asks it to and follows along.
export function useTabSave(tab: OpenTab | null | undefined): TabSave {
  const [record, setRecord] = useState<SaveRecord | null | undefined>(undefined);
  const [started, setStarted] = useState<string | null>(null);

  useEffect(() => {
    if (!tab) return;
    let live = true;
    const key = saveKey(tab.id);
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const next = changes[key]?.newValue as SaveRecord | undefined;
      if (area === "session" && next?.url === tab.url) setRecord(next);
    };
    chrome.storage.onChanged.addListener(onChanged);
    // Asked of the worker, not storage: starting it is what notices a save that was cut off.
    void chrome.runtime
      .sendMessage<SaveStateMessage, SaveRecord | null>({
        type: "lydie-clipper/save-state",
        tabId: tab.id,
        url: tab.url,
      })
      .catch(() => null)
      .then((found) => {
        if (live) setRecord((current) => (current === undefined ? (found ?? null) : current));
      });
    return () => {
      live = false;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, [tab]);

  // A failure is told once: the next popup starts over.
  const failed = record?.state.kind === "failed" ? record.tabId : null;
  useEffect(() => {
    if (failed !== null) void chrome.storage.session.remove(saveKey(failed));
  }, [failed]);

  return {
    record,
    startedHere: !!record && record.id === started,
    start(message) {
      if (!tab) return;
      const id = crypto.randomUUID();
      const { title, type } = message.clip;
      const base = { id, tabId: tab.id, url: tab.url, title, type };
      setStarted(id);
      setRecord({ ...base, state: { kind: "saving" } });
      chrome.runtime
        .sendMessage<SaveMessage, SaveRecord | undefined>({
          type: "lydie-clipper/save",
          id,
          tabId: tab.id,
          url: tab.url,
          ...message,
        })
        .then((accepted) => {
          if (!accepted) throw new Error(UNANSWERED);
          // Another popup's save of this tab was already under way.
          if (accepted.id !== id) setRecord(accepted);
        })
        .catch(() => setRecord({ ...base, state: { kind: "failed", message: UNANSWERED } }));
    },
    clear() {
      if (tab) void chrome.storage.session.remove(saveKey(tab.id));
      setRecord(null);
    },
  };
}

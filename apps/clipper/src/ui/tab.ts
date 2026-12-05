// Reads the active tab: injects page.js (the reader, see page/entry.ts) and calls it. activeTab
// grants this for the tab the popup was opened on, and only then.
import { wantsTranscript, withVideoExtras } from "../clip/video.ts";
import type { PageData } from "../page/extract.ts";
import type { VideoExtras } from "../page/video.ts";

export type TabRead =
  // `settled`: the page once its video's transcript is in (or given up on).
  | { kind: "page"; page: PageData; settled: Promise<PageData> }
  | { kind: "unsupported" }
  | { kind: "error"; message: string };

export async function readActiveTab(): Promise<TabRead> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) return { kind: "unsupported" };
  const target = { tabId: tab.id };
  try {
    await chrome.scripting.executeScript({ target, files: ["page.js"] });
    const [result] = await chrome.scripting.executeScript({
      target,
      func: () => (globalThis as { __lydieClip?: () => unknown }).__lydieClip?.(),
    });
    const page = result?.result as PageData | undefined;
    if (!page) return { kind: "error", message: "The page could not be read." };
    const settled = wantsTranscript(page)
      ? readVideoExtras(tab.id).then((extras) => withVideoExtras(page, extras))
      : Promise.resolve(page);
    return { kind: "page", page, settled };
  } catch (error) {
    // The browser's own pages and its extension store refuse scripts.
    const message = error instanceof Error ? error.message : String(error);
    if (/cannot be scripted|cannot access|extensions gallery/i.test(message)) {
      return { kind: "unsupported" };
    }
    return { kind: "error", message };
  }
}

// How long the popup waits for a transcript before saving without one.
const EXTRAS_TIMEOUT_MS = 8000;

// A YouTube video's transcript and player details, fetched by the reader already in the tab.
async function readVideoExtras(tabId: number): Promise<VideoExtras | null> {
  const read = chrome.scripting
    .executeScript({
      target: { tabId },
      func: () =>
        (globalThis as { __lydieVideoExtras?: () => Promise<unknown> }).__lydieVideoExtras?.(),
    })
    .then(([result]) => (result?.result as VideoExtras | null | undefined) ?? null)
    .catch(() => null);
  const timeout = new Promise<null>((resolve) =>
    setTimeout(() => resolve(null), EXTRAS_TIMEOUT_MS),
  );
  return Promise.race([read, timeout]);
}

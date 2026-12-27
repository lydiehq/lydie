// Reads the active tab: injects page.js (the reader, see page/entry.ts) and calls it. activeTab
// grants this for the tab the popup was opened on, and only then.
import { wantsTranscript, withVideoExtras } from "../clip/video.ts";
import type { PageData } from "../page/extract.ts";
import { withoutTracking } from "../page/urls.ts";
import type { VideoExtras } from "../page/video.ts";

export type OpenTab = { id: number; url: string; title: string };

export type PageRead = {
  kind: "page";
  page: PageData;
  // The page once its video's transcript is in (or given up on).
  settled: Promise<PageData>;
  tab: OpenTab;
  // The page could not be read, so this is only what the tab itself says (a bookmark).
  unread?: boolean;
};

export type TabRead = PageRead | { kind: "unsupported" };

// Scripts run once the document has loaded, which on some pages never happens.
const READ_TIMEOUT_MS = 5000;

export function bookmarkOf(tab: OpenTab): PageRead {
  const page: PageData = {
    url: withoutTracking(tab.url),
    title: tab.title.trim(),
    site: "",
    author: "",
    published: "",
    description: "",
    image: "",
    contentHtml: "",
    wordCount: 0,
    partial: false,
    selectionHtml: "",
    jsonLd: [],
    video: null,
  };
  return { kind: "page", page, settled: Promise.resolve(page), tab, unread: true };
}

// The tab the popup was opened on; null for one whose page is the browser's own.
export async function activeTab(): Promise<OpenTab | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) return null;
  return { id: tab.id, url: tab.url, title: tab.title ?? "" };
}

async function runReader(tabId: number): Promise<PageData | undefined> {
  const target = { tabId };
  await chrome.scripting.executeScript({ target, files: ["page.js"] });
  const [result] = await chrome.scripting.executeScript({
    target,
    func: () => (globalThis as { __lydieClip?: () => unknown }).__lydieClip?.(),
  });
  return result?.result as PageData | undefined;
}

export async function readTab(tab: OpenTab, timeoutMs = READ_TIMEOUT_MS): Promise<TabRead> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  try {
    const page = await Promise.race([runReader(tab.id), timeout]);
    if (!page) return bookmarkOf(tab);
    const settled = wantsTranscript(page)
      ? readVideoExtras(tab.id).then((extras) => withVideoExtras(page, extras))
      : Promise.resolve(page);
    return { kind: "page", page, settled, tab };
  } catch (error) {
    // The browser's own pages and its extension store refuse scripts.
    const message = error instanceof Error ? error.message : String(error);
    if (/cannot be scripted|cannot access|extensions gallery/i.test(message)) {
      return { kind: "unsupported" };
    }
    return bookmarkOf(tab);
  } finally {
    clearTimeout(timer);
  }
}

// How long a clip waits for a transcript before going without one.
const EXTRAS_TIMEOUT_MS = 8000;

// A YouTube video's transcript and player details, fetched by the reader already in the tab.
export async function readVideoExtras(tabId: number): Promise<VideoExtras | null> {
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

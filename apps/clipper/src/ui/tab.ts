// Reads the active tab: injects page.js (the reader, see page/entry.ts) and calls it. activeTab
// grants this for the tab the popup was opened on, and only then.
import type { PageData } from "../page/extract.ts";
import { withoutTracking } from "../page/urls.ts";

// `unread`: the page could not be read, so this is only what the tab itself says (a bookmark).
export type TabRead = { kind: "page"; page: PageData; unread?: boolean } | { kind: "unsupported" };

function tabOnly(url: string, title = ""): TabRead {
  const page: PageData = {
    url: withoutTracking(url),
    title: title.trim(),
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
  };
  return { kind: "page", page, unread: true };
}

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
    return page ? { kind: "page", page } : tabOnly(tab.url, tab.title);
  } catch (error) {
    // The browser's own pages and its extension store refuse scripts.
    const message = error instanceof Error ? error.message : String(error);
    if (/cannot be scripted|cannot access|extensions gallery/i.test(message)) {
      return { kind: "unsupported" };
    }
    return tabOnly(tab.url, tab.title);
  }
}

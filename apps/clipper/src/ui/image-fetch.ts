// Fetching a clip's images: from the popup first (a CORS request from the extension's origin,
// which image CDNs that serve `crossorigin="anonymous"` allow), else from inside the clipped tab,
// whose origin the site's own images are served to. The tab is reached through activeTab, so
// neither way needs a host permission.
import type { FetchedImage, ImageFetcher } from "../images.ts";
import { IMAGE_TIMEOUT_MS, MAX_IMAGE_BYTES } from "../images.ts";

async function fromPopup(url: string, signal: AbortSignal): Promise<FetchedImage> {
  const response = await fetch(url, { signal, credentials: "omit", referrerPolicy: "no-referrer" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (Number(response.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) {
    throw new Error("Too large");
  }
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    contentType: response.headers.get("content-type") ?? "",
  };
}

type TabResult = { base64: string; contentType: string } | { error: string };

// Serialised into the tab by executeScript: it may use nothing from this module. Bytes come back
// as base64, since the result is copied as JSON.
async function fetchInTab(url: string, maxBytes: number, timeoutMs: number): Promise<TabResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { credentials: "omit", signal: controller.signal });
    if (!response.ok) return { error: `HTTP ${response.status}` };
    if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
      return { error: "Too large" };
    }
    const reader = response.body?.getReader();
    if (!reader) return { error: "No body" };
    let size = 0;
    let binary = "";
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      size += read.value.length;
      if (size > maxBytes) return { error: "Too large" };
      for (let i = 0; i < read.value.length; i += 0x8000) {
        binary += String.fromCharCode(...read.value.subarray(i, i + 0x8000));
      }
    }
    return { base64: btoa(binary), contentType: response.headers.get("content-type") ?? "" };
  } catch (error) {
    return { error: String(error) };
  } finally {
    clearTimeout(timer);
    // Ends a download that was given up on.
    controller.abort();
  }
}

async function fromTab(tabId: number, url: string, signal: AbortSignal): Promise<FetchedImage> {
  const run = chrome.scripting.executeScript({
    target: { tabId },
    func: fetchInTab,
    args: [url, MAX_IMAGE_BYTES, IMAGE_TIMEOUT_MS],
  });
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
  });
  let injection: Awaited<typeof run>[number] | undefined;
  try {
    [injection] = await Promise.race([run, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
  const result = injection?.result as TabResult | undefined;
  if (!result || "error" in result) throw new Error(result?.error ?? "No result");
  const binary = atob(result.base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, contentType: result.contentType };
}

export function imageFetcher(tabId: number | undefined): ImageFetcher {
  // A host that refused the popup once is asked from the tab straight away.
  const refused = new Set<string>();
  return async (url, signal) => {
    const host = new URL(url).host;
    if (!refused.has(host)) {
      try {
        return await fromPopup(url, signal);
      } catch (error) {
        if (signal.aborted || tabId === undefined) throw error;
        refused.add(host);
      }
    }
    if (tabId === undefined) throw new Error("No tab");
    return fromTab(tabId, url, signal);
  };
}

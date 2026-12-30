// `@lydie/sync/browser`: what only a web page can give the sync engine. The package's own entry names nothing
// of a browser, so that it runs in any JavaScript (packages/runtime/host).
import { StorageError } from "./attachments.ts";
import type { PutTransport } from "./attachments.ts";
import type { AppLifecycle } from "./types.ts";

export {
  createIndexedDbYjsPersistence,
  deleteIndexedDbYjsPersistence,
  indexedDbYjsDirty,
} from "./collab/indexed-db.ts";

// The browser reports the progress of an upload only here.
export const xhrPut: PutTransport = (target, data, onProgress, signal) =>
  new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(target.method, target.url);
    for (const [name, value] of Object.entries(target.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => onProgress(event.loaded, event.total || data.byteLength);
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new StorageError(xhr.status));
    xhr.onerror = () => reject(new Error("Upload failed: network error"));
    xhr.onabort = () => reject(new Error("Upload aborted"));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(data as Uint8Array<ArrayBuffer>);
  });

// A page can end without another word once it is hidden or goes away.
export const pageLifecycle: AppLifecycle = {
  onHidden(listener) {
    const changed = () => {
      if (document.visibilityState === "hidden") listener();
    };
    addEventListener("pagehide", listener);
    document.addEventListener("visibilitychange", changed);
    return () => {
      removeEventListener("pagehide", listener);
      document.removeEventListener("visibilitychange", changed);
    };
  },
};

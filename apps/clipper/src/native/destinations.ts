// Where the popup saves: the cloud workspace (the clipper's connection) or a folder Lydie has open
// or opened recently. The last choice is remembered in the extension's local storage.
import { useEffect, useState } from "react";

import type { Clip } from "../clip/build.ts";
import { nativeClient, nativeStatus, requestNativePermission, saveToFolder } from "./client.ts";
import type { FolderDestination, NativeStatus } from "./client.ts";

export const CLOUD = "cloud";
const STORAGE_KEY = "native.saveTo";

export type Saved = {
  // "Saved to …", for the popup to say.
  where: string;
  // Set when it went to a folder: "Show in Lydie" opens it.
  folderId?: string;
};

export type Destinations = {
  // null while the app is asked.
  status: NativeStatus | null;
  cloud: boolean;
  folders: FolderDestination[];
  // CLOUD or a folder's id; null when there is nowhere to save.
  selected: string | null;
  select(id: string): void;
  // Asks the browser for native messaging (from a click), then looks for the app.
  allowFolders(): Promise<void>;
  // Saves to the selected place; `cloud` is the hosted save.
  save(clip: Clip, cloud: (clip: Clip) => Promise<unknown>): Promise<Saved>;
  show(folderId: string): Promise<void>;
};

async function remembered(): Promise<string | null> {
  try {
    const value = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

// The remembered place when it is still offered, else the cloud, else the first folder.
export function pick(
  remembered: string | null,
  cloud: boolean,
  folders: readonly FolderDestination[],
): string | null {
  if (remembered === CLOUD && cloud) return CLOUD;
  if (remembered && folders.some((f) => f.id === remembered)) return remembered;
  if (cloud) return CLOUD;
  return folders[0]?.id ?? null;
}

export function useDestinations(cloud: boolean): Destinations {
  const [status, setStatus] = useState<NativeStatus | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const look = () =>
    Promise.all([nativeStatus(), remembered()]).then(([next, saved]) => {
      setStatus(next);
      setChoice((current) => current ?? saved);
      setLoaded(true);
    });

  useEffect(() => {
    void look();
    return () => nativeClient().close();
  }, []);

  const folders = status?.kind === "ready" ? status.folders : [];
  const selected = loaded ? pick(choice, cloud, folders) : null;
  const folder = folders.find((f) => f.id === selected);

  return {
    status: loaded ? status : null,
    cloud,
    folders,
    selected,
    select(id) {
      setChoice(id);
      void chrome.storage.local.set({ [STORAGE_KEY]: id });
    },
    async allowFolders() {
      if (!(await requestNativePermission())) return;
      // Chrome adds the API to open pages once granted; a browser that does not needs a reload.
      if (!chrome.runtime.connectNative) location.reload();
      else await look();
    },
    async save(clip, saveToCloud) {
      if (!folder) {
        await saveToCloud(clip);
        return { where: "your inbox" };
      }
      const saved = await saveToFolder(folder.id, clip);
      return { where: `${saved.inbox} in ${saved.folder.name}`, folderId: folder.id };
    },
    show: (folderId) => nativeClient().show(folderId),
  };
}

import { useEffect, useState } from "react";

import { requestConnect } from "../auth/messages.ts";
import type { Connection } from "../connections.ts";
import {
  DESTINATION_KEYS,
  lastDestination,
  loadConnections,
  rememberLast,
} from "../connections.ts";
import type { Destination } from "../destinations.ts";
import { destinationList, isFolderDestinationId, pickDestination } from "../destinations.ts";
import { nativeClient, nativeStatus, requestNativePermission } from "../native/client.ts";
import type { NativeStatus } from "../native/client.ts";

export type Destinations = {
  // Not known yet whether there is anywhere to save.
  loading: boolean;
  list: Destination[];
  selected: Destination | null;
  select(id: string): void;
  // The desktop app, as far as the folders go; null while it is asked.
  native: NativeStatus | null;
  // Asks the browser to let the clipper talk to Lydie (call it from a click), then asks Lydie.
  allowFolders(): Promise<void>;
  // Lydie's sign-in window; the popup closes when it opens, and opens again afterwards.
  // `another`: let the person pick a workspace instead of the one they consented to before.
  // `apiUrl`: the server to sign in to, when not the settings' one.
  // Resolves with what went wrong, if anything did.
  connect(options?: { another?: boolean; apiUrl?: string }): Promise<string | null>;
  show(folderId: string): Promise<void>;
};

export function useDestinations(): Destinations {
  const [connections, setConnections] = useState<Connection[] | undefined>(undefined);
  const [remembered, setRemembered] = useState<string | null | undefined>(undefined);
  const [native, setNative] = useState<NativeStatus | null>(null);
  const [choice, setChoice] = useState<string | null>(null);

  const askNative = () => nativeStatus().then(setNative);

  useEffect(() => {
    const look = () => {
      void loadConnections().then(setConnections);
      return lastDestination().then(setRemembered);
    };
    void look();
    void askNative();
    // Picking writes the last destination too, so what is stored is also the newest choice.
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === "local" && DESTINATION_KEYS.some((key) => key in changes))
        void look().then(() => setChoice(null));
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => {
      chrome.storage.onChanged.removeListener(onChanged);
      nativeClient().close();
    };
  }, []);

  const folders = native?.kind === "ready" ? native.folders : [];
  const list = destinationList(connections ?? [], folders);
  const wanted = choice ?? remembered ?? null;
  // Waits for Lydie only when its answer decides what the popup shows: nothing else to save to,
  // or a folder was the last choice. A cloud workspace is there at once.
  const loading =
    connections === undefined ||
    remembered === undefined ||
    (native === null && (connections.length === 0 || isFolderDestinationId(wanted)));

  return {
    loading,
    list,
    selected: loading ? null : pickDestination(list, wanted),
    native,
    select(id) {
      setChoice(id);
      void rememberLast(id);
    },
    async allowFolders() {
      if (!(await requestNativePermission())) return;
      // Chrome adds the API to open pages once granted; a browser that does not needs a reload.
      if (!chrome.runtime.connectNative) location.reload();
      else await askNative();
    },
    connect: ({ another = false, apiUrl } = {}) =>
      requestConnect({
        reopenPopup: true,
        chooseWorkspace: another,
        ...(apiUrl ? { apiUrl } : {}),
      }).then(
        (reply) => (reply.ok || reply.reason === "cancelled" ? null : reply.message),
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      ),
    show(folderId) {
      // A connection made before the save may still think Lydie isn't running.
      nativeClient().close();
      return nativeClient().show(folderId);
    },
  };
}

import type { PeerDocument } from "@lydie/bridge-fs/browser";
import type { TextConflict } from "@lydie/markdown";

// What a device knows of one document of its folder.
export type Row =
  // As the folder and the workspace last agreed on it.
  | { kind: "shared"; document: PeerDocument }
  // Deleted for good here, while it is in the others' trash.
  | { kind: "emptied" }
  // The device may no longer read the page. `document`: the last it had of it; `left`: its file
  // is in the trash, where it stays unless the page comes back.
  | { kind: "taken"; document: PeerDocument; left: boolean }
  // Only on this device: the copy of an edit to a page it may not edit, a page the relay did not
  // take, or one it may not place (tried again when it may).
  | { kind: "local"; why: "copy" | "refused" | "unplaced" };

// An edit to a page that the workspace does not have and that is still to be kept beside it.
export type Owed = { id: string; text: string; conflicts: TextConflict[] };

export type StoredPeer = { rows: Map<string, Row>; owed: Map<string, Owed> };

// null: forget it.
export type PeerChange = { rows: Map<string, Row | null>; owed: Map<string, Owed | null> };

// Where a `FolderPeer` keeps what it knows between runs. `save` stores all of a change or nothing.
export type PeerStorage = {
  // null when nothing was ever saved.
  load(): Promise<StoredPeer | null>;
  save(change: PeerChange): Promise<void>;
};

export function memoryPeerStorage(): PeerStorage {
  let stored: StoredPeer | null = null;
  const put = <T>(into: Map<string, T>, change: Map<string, T | null>) => {
    for (const [key, value] of change) {
      if (value === null) into.delete(key);
      else into.set(key, value);
    }
  };
  return {
    load: async () => stored && { rows: new Map(stored.rows), owed: new Map(stored.owed) },
    async save(change) {
      stored ??= { rows: new Map(), owed: new Map() };
      put(stored.rows, change.rows);
      put(stored.owed, change.owed);
    },
  };
}

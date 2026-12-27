// Where a clip can go, as one list for the popup's "Save to" picker: each connected cloud
// workspace (saved through its API), then each folder the desktop app offers (saved through it).
import type { FolderDestination } from "@lydie/contract";

import type { Connection } from "./connections.ts";
import { DEFAULT_API } from "./connections.ts";

export type Destination =
  | { kind: "cloud"; id: string; name: string; detail: string; connection: Connection }
  | { kind: "folder"; id: string; name: string; detail: string; folder: FolderDestination };

const FOLDER = "folder:";

// Connection ids are API addresses, so a folder's id gets a prefix of its own.
export const folderDestinationId = (folderId: string) => `${FOLDER}${folderId}`;

const MAC = /Mac/.test(globalThis.navigator?.userAgent ?? "");

export const ON_THIS_COMPUTER = MAC ? "on this Mac" : "on this computer";

export function cloudDetail(connection: Connection): string {
  return connection.apiUrl === DEFAULT_API ? "Lydie Cloud" : new URL(connection.apiUrl).host;
}

export function destinationList(
  connections: readonly Connection[],
  folders: readonly FolderDestination[],
): Destination[] {
  return [
    ...connections.map((connection): Destination => ({
      kind: "cloud",
      id: connection.id,
      // A clipper key doesn't say the workspace's name.
      name: connection.workspace.name || "Cloud workspace",
      detail: cloudDetail(connection),
      connection,
    })),
    ...folders.map((folder): Destination => ({
      kind: "folder",
      id: folderDestinationId(folder.id),
      name: folder.name,
      detail: folder.path,
      folder,
    })),
  ];
}

// The one saved to last while it is still offered, else the first.
export function pickDestination(
  list: readonly Destination[],
  remembered: string | null,
): Destination | null {
  return list.find((d) => d.id === remembered) ?? list[0] ?? null;
}

export function isFolderDestinationId(id: string | null): boolean {
  return !!id?.startsWith(FOLDER);
}

// What a screen reader says for it, and what typing in the closed picker matches.
export function destinationText(destination: Destination): string {
  return destination.kind === "cloud"
    ? `${destination.name} · ${destination.detail}`
    : `${destination.name} · folder ${ON_THIS_COMPUTER}`;
}

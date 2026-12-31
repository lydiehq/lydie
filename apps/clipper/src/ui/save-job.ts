// A save, run by the service worker (`background.ts`) so it finishes with the popup closed. How far
// it is lives in session storage, one record per tab, which the popup shows whenever it is open.
import { uuidFloor } from "@lydie/contract";
import type { CaptureType, FolderDestination } from "@lydie/contract";

import { ConnectError } from "../auth/oauth.ts";
import type { Clip } from "../clip/build.ts";
import { buildClip } from "../clip/build.ts";
import { withVideoExtras } from "../clip/video.ts";
import { CaptureError } from "../connection.ts";
import type { Store } from "../connections.ts";
import { loadConnections, refreshingFetch } from "../connections.ts";
import type { Destination } from "../destinations.ts";
import { destinationList } from "../destinations.ts";
import type { CopyOptions } from "../images.ts";
import { sha256 } from "../images.ts";
import type { PageData } from "../page/extract.ts";
import type { Saved } from "../save.ts";
import { saveTo } from "../save.ts";
import { imageFetcher } from "./image-fetch.ts";
import { readVideoExtras } from "./tab.ts";

export type SaveState =
  | { kind: "saving"; copying?: { done: number; total: number } }
  | { kind: "saved"; saved: Saved }
  // `reconnect`: the server to sign in to again, when that is what helps.
  | { kind: "failed"; message: string; reconnect?: { apiUrl: string } };

export type SaveRecord = {
  id: string;
  tabId: number;
  // The tab's address when saving started: once it shows another page, the record isn't about it.
  url: string;
  title: string;
  type: CaptureType;
  // The person kept it in the inbox, though a collection takes its type.
  useInbox?: boolean;
  state: SaveState;
};

export type SaveMessage = {
  type: "lydie-clipper/save";
  id: string;
  tabId: number;
  url: string;
  // A connection's id (its tokens stay in storage), or a folder as the app listed it.
  destination:
    | { kind: "cloud"; id: string; useInbox?: boolean }
    | { kind: "folder"; folder: FolderDestination };
  clip: Clip;
  // Set when a video is saved before its transcript arrived: the worker gets it from the tab.
  awaitsTranscript?: PageData;
};

export type SaveStateMessage = {
  type: "lydie-clipper/save-state";
  tabId: number;
  url: string;
};

const hasType = (value: unknown, type: string) =>
  !!value && typeof value === "object" && (value as { type?: unknown }).type === type;

export const isSaveMessage = (value: unknown): value is SaveMessage =>
  hasType(value, "lydie-clipper/save");
export const isSaveStateMessage = (value: unknown): value is SaveStateMessage =>
  hasType(value, "lydie-clipper/save-state");

const PREFIX = "save:";
export const saveKey = (tabId: number) => `${PREFIX}${tabId}`;

// The page a clip becomes, kept until a save of it is known to have arrived: saving again after a lost
// answer sends the same one, which Lydie then has already.
const pageKey = (tabId: number) => `clip-page:${tabId}`;
type ClipPage = { of: string; id: string };

async function clipPage(store: Store, { tabId, url, destination, clip }: SaveMessage) {
  const to = destination.kind === "cloud" ? destination.id : `folder:${destination.folder.id}`;
  const inbox = destination.kind === "cloud" && destination.useInbox === true;
  const of = JSON.stringify([url, to, inbox, clip.type, clip.title]);
  const kept = (await store.get(pageKey(tabId))) as ClipPage | undefined;
  if (kept?.of === of) return kept.id;
  // In order of time, as Lydie's own ids are.
  const id = `${uuidFloor(Date.now()).slice(0, 14)}7${crypto.randomUUID().slice(15)}`;
  await store.set(pageKey(tabId), { of, id } satisfies ClipPage);
  return id;
}

const INTERRUPTED =
  "The browser stopped this save before it finished. Look for the page in Lydie, then save again if it isn’t there.";

export type SaverDeps = {
  store: Store & { all(): Promise<Record<string, unknown>> };
  run(
    message: SaveMessage,
    onProgress: (done: number, total: number) => void,
    pageId: string,
  ): Promise<Saved>;
  failure(error: unknown, message: SaveMessage): Promise<Extract<SaveState, { kind: "failed" }>>;
  onFailed(record: SaveRecord): Promise<void>;
};

export type Saver = {
  state(tabId: number, url: string): Promise<SaveRecord | null>;
  // `accepted`: the save for this tab, the one already under way when there is one.
  start(message: SaveMessage): { accepted: Promise<SaveRecord>; finished: Promise<void> };
};

export function createSaver(deps: SaverDeps): Saver {
  // The newest save of each tab.
  const running = new Map<number, { record: SaveRecord; finished: Promise<void> }>();

  // A save under way in storage when the worker starts was cut off with the last one. It isn't
  // sent again: the server may have it, and would add the page twice.
  const swept = deps.store
    .all()
    .then(async (all) => {
      for (const [key, value] of Object.entries(all)) {
        const record = value as SaveRecord;
        if (!key.startsWith(PREFIX) || record.state.kind !== "saving") continue;
        const state: SaveState = { kind: "failed", message: INTERRUPTED };
        await deps.store.set(key, { ...record, state });
      }
    })
    .catch(() => undefined);

  return {
    async state(tabId, url) {
      await swept;
      const record = (await deps.store.get(saveKey(tabId))) as SaveRecord | undefined;
      return record?.url === url ? record : null;
    },
    start(message) {
      const { id, tabId, url, clip, destination } = message;
      const current = running.get(tabId);
      if (current?.record.url === url) {
        return { accepted: Promise.resolve(current.record), finished: current.finished };
      }
      const entry = {
        record: {
          id,
          tabId,
          url,
          title: clip.title,
          type: clip.type,
          ...(destination.kind === "cloud" && destination.useInbox ? { useInbox: true } : {}),
          state: { kind: "saving" },
        } as SaveRecord,
        finished: Promise.resolve(),
      };
      running.set(tabId, entry);
      let pageId = "";
      // First, so that whoever is told the save was accepted finds it running.
      let writes: Promise<void> = swept.then(async () => {
        pageId = await clipPage(deps.store, message);
      });
      const put = (state: SaveState): Promise<void> => {
        const record = { ...entry.record, state };
        entry.record = record;
        writes = writes
          .then(async () => {
            // The tab went on to another page, which is being saved too.
            if (running.get(tabId) !== entry) return;
            await deps.store.set(saveKey(tabId), record);
          })
          .catch(() => undefined);
        return writes;
      };
      const work = async () => {
        await put({ kind: "saving" });
        try {
          const saved = await deps.run(
            message,
            (done, total) => void put({ kind: "saving", copying: { done, total } }),
            pageId,
          );
          await deps.store.remove(pageKey(tabId));
          await put({ kind: "saved", saved });
        } catch (error) {
          await put(await deps.failure(error, message));
          await deps.onFailed(entry.record).catch(() => undefined);
        } finally {
          if (running.get(tabId) === entry) running.delete(tabId);
        }
      };
      entry.finished = work();
      return { accepted: writes.then(() => entry.record), finished: entry.finished };
    },
  };
}

// What a failed save tells the person: which workspace needs connecting again, when that is it.
export async function saveFailure(
  error: unknown,
  message: SaveMessage,
  store?: Store,
): Promise<Extract<SaveState, { kind: "failed" }>> {
  const text = error instanceof Error ? error.message : String(error);
  const { destination } = message;
  const signedOut = error instanceof ConnectError && error.reason === "revoked";
  const refused = error instanceof CaptureError && error.reconnect;
  if (destination.kind !== "cloud" || !(signedOut || refused)) {
    return { kind: "failed", message: text };
  }
  const connection = (await loadConnections(store)).find((c) => c.id === destination.id);
  if (!connection) return { kind: "failed", message: text };
  const name = connection.workspace.name || "This workspace";
  return {
    kind: "failed",
    message:
      refused && error.status === 403
        ? `The clipper may not add to ${name}’s inbox. Connect it again.`
        : `${name} needs to be connected again.`,
    reconnect: { apiUrl: connection.apiUrl },
  };
}

async function resolveDestination(to: SaveMessage["destination"]): Promise<Destination> {
  const list =
    to.kind === "folder"
      ? destinationList([], [to.folder])
      : destinationList(
          (await loadConnections()).filter((c) => c.id === to.id),
          [],
        );
  if (!list[0]) throw new Error("This workspace was disconnected. Pick another place to save.");
  return list[0];
}

export async function runSave(
  message: SaveMessage,
  onProgress: (done: number, total: number) => void,
  pageId?: string,
): Promise<Saved> {
  const destination = await resolveDestination(message.destination);
  let { clip } = message;
  if (message.awaitsTranscript) {
    const page = withVideoExtras(message.awaitsTranscript, await readVideoExtras(message.tabId));
    // A video's body is built from its details; no HTML is converted, which needs a document.
    clip = { ...buildClip(page, clip.type, () => ""), title: clip.title };
  }
  const images: CopyOptions = {
    fetchImage: imageFetcher(message.tabId),
    hash: sha256,
    onProgress,
    ...(destination.kind === "cloud"
      ? { fetcher: refreshingFetch(destination.connection) as typeof fetch }
      : {}),
  };
  const { destination: to } = message;
  return saveTo(destination, clip, images, {
    useInbox: to.kind === "cloud" && to.useInbox === true,
    ...(pageId ? { pageId } : {}),
  });
}

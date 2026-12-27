// The folder this app shares with its extensions (the App Group), and what is done with it.
import { ExtensionStorage } from "@bacons/apple-targets";
import { openNativeStore } from "@lydie/store/react-native";
import { requireOptionalNativeModule } from "expo";
import { Directory, File, Paths } from "expo-file-system";

import type { CaptureItem } from "./capture-item";
import type { QueueFiles } from "./capture-queue";
import { CaptureHeld, saveHosted, saveLocal } from "./capture-save";
import { shareDestinations } from "./capture-widget";
import type { ShareDestinations, WidgetSnapshot } from "./capture-widget";
import { coreHost } from "./core";
import type { Core } from "./core-host";
import { createLocalImages } from "./local-images";
import { createImageFiles } from "./local-images-native";
import { openLocalWorkspace } from "./local-workspace";
import { cloud } from "./session-native";

// Absent on Android, and in a build made before it.
const native = requireOptionalNativeModule<{
  addListener(event: "onShortcut", listener: () => void): { remove(): void };
  takeShortcut(): string | null;
  writeJPEG(from: string, to: string): Promise<void>;
}>("Capture");
const plume = requireOptionalNativeModule<{ excludeFromBackup?(paths: string[]): void }>("Plume");

// The one group of this build (app.json, app.config.js).
const container = Object.values(Paths.appleSharedContainers)[0] ?? null;
const root = container ? new Directory(container, "capture") : null;

export const hasShareSheet = root !== null;

const DAY_SECONDS = 86_400;
const REMOVED = ".gone-";
// An item the extension is still writing: `.new-<seconds>-<id>`.
const UNFINISHED = /^\.new-(\d+)-/;

function createQueueFiles(folder: Directory): QueueFiles {
  const fileOf = (itemId: string, fileId: string) => new File(folder, itemId, fileId);
  return {
    async list() {
      if (!folder.exists) return [];
      const entries = [];
      for (const entry of folder.list()) {
        if (!(entry instanceof Directory)) continue;
        const { name } = entry;
        const begun = UNFINISHED.exec(name)?.[1];
        const isLeftOver = begun
          ? Date.now() / 1000 - Number(begun) > DAY_SECONDS
          : name.startsWith(REMOVED);
        if (isLeftOver) entry.delete();
        if (name.startsWith(".")) continue;
        const description = new File(entry, "item.json");
        entries.push({
          id: name,
          json: description.exists ? await description.text().catch(() => null) : null,
        });
      }
      return entries;
    },
    async read(itemId, fileId) {
      const file = fileOf(itemId, fileId);
      return file.exists ? file.bytes() : null;
    },
    async asJpeg(itemId, fileId) {
      if (!native) throw new CaptureHeld("waiting", "Update Lydie to save this image.");
      const copy = new File(Paths.cache, `${fileId}.jpg`);
      try {
        await native.writeJPEG(fileOf(itemId, fileId).uri, copy.uri);
        return await copy.bytes();
      } finally {
        if (copy.exists) copy.delete();
      }
    },
    write: async (id, json) => writeWhole(new Directory(folder, id), "item.json", json),
    async remove(id) {
      const entry = new Directory(folder, id);
      if (!entry.exists) return;
      // Out of the queue in one step: a removal cut short must not leave half an item.
      entry.rename(`${REMOVED}${id}`);
      entry.delete();
    },
  };
}

function writeWhole(folder: Directory, name: string, text: string) {
  folder.create({ intermediates: true, idempotent: true });
  const part = new File(folder, `${name}.part`);
  part.write(text);
  part.moveSync(new File(folder, name), { overwrite: true });
}

export const queueFiles = root ? createQueueFiles(new Directory(root, "queue")) : null;

export async function saveItem(item: CaptureItem): Promise<void> {
  const files = queueFiles!;
  if (item.destination.kind === "hosted") {
    if (!cloud) throw new CaptureHeld("refused", "This build has no hosted workspaces.");
    await saveHosted(item, files, cloud.session);
    return;
  }
  const state = coreHost.getSnapshot();
  if (state.kind !== "open") throw new CaptureHeld("waiting", "Lydie is still opening.");
  const blob = createImageFiles();
  const { core } = state;
  if (core.images) {
    await saveLocal(item, files, { ...core, images: core.images, blob });
    return;
  }
  // A hosted workspace is open: the notes on this phone are opened beside it for a moment.
  const store = await openNativeStore({ dbFilename: "lydie-local.db" });
  try {
    const workspace = await openLocalWorkspace(store, blob);
    const images = createLocalImages(workspace, blob);
    await saveLocal(item, files, { ...workspace, images, blob });
  } finally {
    await store.close();
  }
}

async function readShared<T>(name: string): Promise<T | null> {
  try {
    return JSON.parse(await new File(root!, name).text()) as T;
  } catch {
    return null;
  }
}

function writeShared(name: string, value: unknown) {
  writeWhole(root!, name, JSON.stringify(value));
  const { uri } = new File(root!, name);
  // Names from hosted workspaces stay out of backups, as their databases do. Each write is a new file.
  plume?.excludeFromBackup?.([decodeURIComponent(uri.replace(/^file:\/\//, ""))]);
}

const DESTINATIONS = "destinations.json";
const WIDGET = "widget.json";

export async function publishDestinations(core: Core): Promise<void> {
  if (!root) return;
  const account = cloud?.session.state.get() ?? { status: "signed-out" as const };
  const listed =
    account.status === "signed-in" ? await cloud!.session.workspaces().catch(() => null) : null;
  const before = await readShared<ShareDestinations>(DESTINATIONS);
  // Someone signed in or out meanwhile, which publishes again.
  if (cloud && cloud.session.state.get() !== account) return;
  const open = core.hosted?.workspaceId ?? null;
  writeShared(DESTINATIONS, shareDestinations(account, listed, before, open));
}

export async function widgetShowsTitles(): Promise<boolean> {
  return (await readShared<WidgetSnapshot>(WIDGET))?.titles ?? true;
}

// Undefined `titles` keeps the person's choice.
export async function publishPages(
  shown: Omit<WidgetSnapshot, "titles">,
  titles?: boolean,
): Promise<void> {
  if (!root) return;
  const before = await readShared<WidgetSnapshot>(WIDGET);
  const isShown = titles ?? before?.titles ?? true;
  const next: WidgetSnapshot = { ...shown, titles: isShown, pages: isShown ? shown.pages : [] };
  if (JSON.stringify(next) === JSON.stringify(before)) return;
  writeShared(WIDGET, next);
  ExtensionStorage.reloadWidget();
}

export const shortcuts = {
  take: () => native?.takeShortcut() ?? null,
  subscribe(listener: () => void) {
    const subscription = native?.addListener("onShortcut", listener);
    return () => subscription?.remove();
  },
};

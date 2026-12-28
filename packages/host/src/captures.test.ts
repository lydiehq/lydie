import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { uuid } from "@lydie/runtime";
import { createDirectoryBlob, openNodeStore } from "@lydie/store/node";
import { createObservable } from "@lydie/sync";
import type { SessionState, SessionUser, WorkspaceSummary } from "@lydie/sync";

import { sharedFolder } from "../test/capture-phone.ts";
import { until } from "../test/until.ts";
import { createQueueFiles } from "./capture-files.ts";
import type { CaptureItem } from "./capture-item.ts";
import { createCaptures } from "./captures.ts";
import type { CapturesOptions } from "./captures.ts";
import { assembleCore } from "./core-host.ts";
import type { Core, CoreState } from "./core-host.ts";
import { createLocalImages } from "./local-images.ts";
import { openLocalWorkspace } from "./local-workspace.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const temporary = () => {
  const dir = mkdtempSync(join(tmpdir(), "lydie-captures-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const asJpeg = async () => new Uint8Array();

test("what the extension never finished goes after a day, and what it is writing stays", async () => {
  const dir = temporary();
  const queue = join(dir, "queue");
  const now = 1_800_000_000_000;
  const seconds = (hoursAgo: number) => now / 1000 - hoursAgo * 3600;
  const [old, recent] = [`.new-${seconds(25)}-${uuid()}`, `.new-${seconds(23)}-${uuid()}`];
  const id = uuid();
  for (const name of [old, recent, `.gone-${uuid()}`, id])
    mkdirSync(join(queue, name), { recursive: true });
  const files = createQueueFiles(sharedFolder(dir), { asJpeg, now: () => now });
  // One whose description is missing is listed: it is told to the person.
  expect(await files.list()).toEqual([{ id, json: null }]);
  expect(readdirSync(queue).toSorted()).toEqual([recent, id].toSorted());
});

const maya: SessionUser = { id: "u1", email: "maya@example.com", name: "Maya", image: null };

async function app() {
  const dir = temporary();
  const folder = sharedFolder(dir);
  const directory = createDirectoryBlob(join(dir, "attachments"));
  const images = {
    ...directory,
    has: (key: string) => directory.has!(key),
    urlOf: (key: string) => key,
  };
  const path = join(dir, "lydie-local.sqlite");
  const openLocal = async () => openLocalWorkspace(await openNodeStore({ path }), images);

  let state: CoreState = { kind: "opening" };
  const listeners = new Set<() => void>();
  const session = createObservable<SessionState>({ status: "signed-out" });
  let reloads = 0;
  const options: CapturesOptions = {
    coreHost: {
      getSnapshot: () => state,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    session: {
      state: session,
      user: () => null,
      api: {} as never,
      workspaces: async () => [{ id: "w1", name: "Acme", role: "owner" } as WorkspaceSummary],
    },
    folder,
    files: createQueueFiles(folder, { asJpeg }),
    images,
    openLocal,
    onReport: () => {},
    reloadWidgets: () => void reloads++,
  };
  const captures = createCaptures(options);
  cleanups.push(captures.close);
  const share = async (title: string) => {
    const item: CaptureItem = {
      version: 1,
      id: uuid(),
      createdAt: new Date().toISOString(),
      title,
      note: "",
      text: "words",
      files: [],
      destination: { kind: "local" },
    };
    await options.files.write(item.id, JSON.stringify(item));
    return { id: item.id, isWaiting: () => existsSync(join(dir, "queue", item.id)) };
  };
  const json = async (name: string) => {
    const bytes = await folder.read(name);
    return bytes && JSON.parse(new TextDecoder().decode(bytes));
  };
  return {
    captures,
    share,
    json,
    openLocal,
    images,
    session,
    reloads: () => reloads,
    show(core: Core | null) {
      state = core ? { kind: "open", core } : { kind: "opening" };
      for (const listener of [...listeners]) listener();
    },
  };
}

async function localCore({ openLocal, images }: Awaited<ReturnType<typeof app>>) {
  const workspace = await openLocal();
  const core = await assembleCore(workspace, null, createLocalImages(workspace, images));
  cleanups.push(() => core.close());
  return core;
}

test("the queue is emptied when a workspace opens, in the foreground and when the account changes", async () => {
  const it = await app();
  const first = await it.share("At launch");
  it.captures.foreground();
  expect(first.isWaiting()).toBe(true);
  const core = await localCore(it);
  it.show(core);
  await until(() => !first.isWaiting(), "the first item");
  expect((await core.store.getDoc(first.id))?.document.title).toBe("At launch");

  const second = await it.share("In the foreground");
  it.captures.foreground();
  await until(() => !second.isWaiting(), "the second item");

  const third = await it.share("After signing in");
  it.session.set({ status: "signed-in", token: "t", user: maya });
  await until(() => !third.isWaiting(), "the third item");
  await until(
    async () => (await it.json("destinations.json"))?.destinations.length === 2,
    "places",
  );
  it.session.set({ status: "signed-out" });
  await until(
    async () => (await it.json("destinations.json")).destinations.length === 1,
    "no place",
  );
});

test("an item for this phone is saved here while a hosted workspace is open", async () => {
  const it = await app();
  const item = await it.share("For this phone");
  // The hosted workspace, as far as this goes: it has no images of the phone's own.
  const other = await openNodeStore({ path: join(temporary(), "hosted.sqlite") });
  const hosted = await assembleCore(await openLocalWorkspace(other), null);
  cleanups.push(() => hosted.close());
  it.show(hosted);
  await until(() => !item.isWaiting(), "the item");
  expect(await other.getDoc(item.id)).toBeNull();
  const { store } = await it.openLocal();
  cleanups.push(() => store.close());
  expect((await store.getDoc(item.id))?.document.title).toBe("For this phone");
});

test("the widgets follow the pages opened, and name none once the person turned that off", async () => {
  const it = await app();
  const core = await localCore(it);
  it.show(core);
  const { id } = await core.runtime.ops.doc.create({
    workspaceId: core.workspaceId,
    title: "Soup",
  });
  core.tree.visited(id);
  const first = async () => (await it.json("widget.json"))?.pages[0]?.title;
  await until(async () => (await first()) === "Soup", "the page on the widget");
  expect(it.reloads()).toBeGreaterThan(0);
  const { widgetTitles } = it.captures.ports(core);
  await widgetTitles!.write(false);
  expect(await it.json("widget.json")).toEqual({ hosted: false, pages: [], titles: false });
  expect(await widgetTitles!.read()).toBe(false);
});

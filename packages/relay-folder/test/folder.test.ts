import { afterEach, describe, expect, test } from "bun:test";

import { memoryVaultFiles } from "@lydie/bridge-fs/memory";
import { SyncClient, treePlacement } from "@lydie/relay";
import type { Place, Placement } from "@lydie/relay";
import { TestRelay } from "@lydie/relay/testing";

import { materialise } from "../src/index.ts";
import { cleanup, joinDevice, publish, quiesce, WORKSPACE_ID } from "./device.ts";
import type { Device, DeviceOptions } from "./device.ts";
import { fuzz } from "./fuzz.ts";

const open: Device[] = [];
afterEach(async () => {
  for (const d of open.splice(0)) await d.close();
  cleanup();
});

async function devices(
  initial: Record<string, string>,
  options: DeviceOptions = {},
  joining: DeviceOptions = {},
) {
  const relay = new TestRelay(8);
  const a = await publish("a", relay, initial, options);
  open.push(a);
  await quiesce(relay, [a]);
  const b = await joinDevice("b", relay, joining);
  open.push(b);
  await quiesce(relay, [a, b]);
  return { relay, a, b, settle: () => quiesce(relay, [a, b]) };
}

const idAt = (d: Device, path: string) => d.vault.bridge.idOf(path)!;
const body = (text: string | undefined) => text?.replace(/^---\n[\s\S]*?\n---\n/, "");

test("a device that joins gets the same folder, collections, order and trash included, with no page opened", async () => {
  const { relay, a, settle } = await devices({
    "Plan.md": "plan\n",
    "Plan/Second.md": "second\r\n",
    "Plan/First.md": "---\ntags:   [a, b]\n---\n*   by hand\n",
    "Old.md": "old\n",
    "Empty/": "",
  });
  const { ops } = a.vault.runtime;
  const { workspaceId } = a.vault;
  const { database } = await ops.database.create({ workspaceId, title: "Tasks" });
  await ops.database.createRow({ databaseId: database.id, title: "Row", values: {} });
  await ops.doc.move({
    id: idAt(a, "Plan/Second"),
    parentId: idAt(a, "Plan"),
    beforeId: idAt(a, "Plan/First"),
  });
  await ops.doc.delete({ id: idAt(a, "Old") });
  await settle();

  const client = new SyncClient();
  client.connect(relay.transport("reader"));
  await client.whenIdle();
  await materialise({ client, files: memoryVaultFiles(), workspaceId: WORKSPACE_ID });
  // The tree itself.
  expect(client.openCount).toBe(1);
  client.disconnect();

  const c = await joinDevice("c", relay);
  open.push(c);
  await quiesce(relay, [a, c]);
  const folder = await a.folder();
  expect(folder["Tasks/Tasks.base"]).toContain('file.inFolder("Tasks")');
  expect(folder["Plan/First.md"]).toEndWith("---\n*   by hand\n");
  expect(body(folder[".trash/Old.md"])).toBe("old\n");
  expect(await c.folder()).toEqual(folder);
  const titles = async (d: Device) =>
    (await d.vault.store.listTree(workspaceId)).map((t) => t.title);
  expect(await titles(c)).toEqual(await titles(a));
  expect((await titles(c)).indexOf("Second")).toBeLessThan((await titles(c)).indexOf("First"));
});

describe("edits that follow from a change are made once", () => {
  test("a rename rewrites links on one device, and a collection's file names its own folder on each", async () => {
    const { a, b, settle } = await devices({ "One.md": "see [[Two]]\n", "Two.md": "two\n" });
    const { workspaceId, runtime } = a.vault;
    const { database } = await runtime.ops.database.create({ workspaceId, title: "Tasks" });
    await settle();
    await a.vault.runtime.ops.doc.rename({ id: idAt(a, "Two"), title: "New" });
    await b.vault.runtime.ops.doc.rename({ id: database.id, title: "Work" });
    await settle();

    const folder = await a.folder();
    expect(body(folder["One.md"])).toBe("see [[New]]\n");
    expect(folder["Work/Work.base"]).toContain('file.inFolder("Work")');
    expect(await b.folder()).toEqual(folder);
  });

  test("two pages with one name are numbered alike everywhere, and the number is not a rename", async () => {
    const { a, b, settle } = await devices({ "One.md": "one\n", "Two.md": "two\n" });
    a.offline();
    b.offline();
    const [one, two] = [idAt(a, "One"), idAt(a, "Two")];
    await a.vault.runtime.ops.doc.rename({ id: one, title: "Plan" });
    await b.vault.runtime.ops.doc.rename({ id: two, title: "Plan" });
    a.online();
    b.online();
    await settle();
    expect(new Set(Object.keys(await a.folder()))).toEqual(new Set(["Plan.md", "Plan 1.md"]));
    expect(await b.folder()).toEqual(await a.folder());

    // Once the other is gone from the name, the number goes too.
    const first = idAt(a, "Plan");
    await a.vault.runtime.ops.doc.rename({ id: first, title: "Other" });
    await settle();
    expect(new Set(Object.keys(await b.folder()))).toEqual(new Set(["Other.md", "Plan.md"]));
  });
});

test("the same words changed here and elsewhere: the page keeps the others', ours is a copy everywhere", async () => {
  // Without a watcher this device finds its own change only when the other one arrives.
  const { a, b, settle } = await devices({ "Note.md": "Meet at noon.\n" }, {}, { watch: false });
  await b.edit("Note.md", (text) => text.replace("noon", "midnight"));
  await a.edit("Note.md", (text) => text.replace("noon", "one"));
  await settle();

  expect(b.conflicts).toHaveLength(1);
  const { conflictPath } = b.conflicts[0]!;
  const folder = await a.folder();
  expect(Object.keys(folder).sort()).toEqual(["Note.md", conflictPath].sort());
  expect(body(folder["Note.md"])).toBe("Meet at one.\n");
  expect(body(folder[conflictPath])).toBe("Meet at midnight.\n");
  expect(await b.folder()).toEqual(folder);
});

test("an edit to a page someone else trashed is in the trash on both, and restoring brings it back", async () => {
  const { a, b, settle } = await devices({ "Note.md": "note\n" });
  const id = idAt(a, "Note");
  b.offline();
  await a.vault.runtime.ops.doc.delete({ id });
  await b.edit("Note.md", (text) => `${text}\nmore\n`);
  await b.vault.bridge.idle();
  b.online();
  await settle();
  for (const d of [a, b]) expect(body((await d.folder())[".trash/Note.md"])).toBe("note\n\nmore\n");

  await a.vault.runtime.ops.doc.restore({ id });
  await settle();
  for (const d of [a, b]) expect(body((await d.folder())["Note.md"])).toBe("note\n\nmore\n");
  expect((await a.vault.store.getDoc(id))?.body?.markdown).toBe("note\n\nmore\n");
});

test("the folder follows its placement also when that refuses what was set", async () => {
  const kept = (client: SyncClient): Placement => {
    const tree = treePlacement(client);
    const listeners = new Set<() => void>();
    return {
      all: tree.all,
      set(id: string, change: Partial<Place>) {
        const { parent, ...rest } = change;
        const isNew = !tree.all().has(id);
        tree.set(id, isNew ? change : rest);
        if (parent !== undefined && !isNew) queueMicrotask(() => listeners.forEach((l) => l()));
      },
      subscribe(listener) {
        listeners.add(listener);
        const stop = tree.subscribe(listener);
        return () => {
          listeners.delete(listener);
          stop();
        };
      },
    };
  };
  const { a, settle } = await devices(
    { "Note.md": "note\n", "Folder/Other.md": "other\n" },
    { placement: kept },
  );
  await a.vault.runtime.ops.doc.move({ id: idAt(a, "Note"), parentId: idAt(a, "Folder") });
  await settle();
  expect(Object.keys(await a.folder())).toEqual(["Folder/Other.md", "Note.md"]);
});

test("a file that cannot be written is left alone, and written once it can be", async () => {
  const { a, b, settle } = await devices({ "Note.md": "note\n", "Other.md": "other\n" });
  const replace = b.files.replace!;
  b.files.replace = (path, ...rest) =>
    path === "Note.md" ? Promise.reject(new Error("disk full")) : replace(path, ...rest);
  const append = (text: string) => `${text}\nmore\n`;
  await a.edit("Note.md", append);
  await settle();
  expect(b.errors.map(String)).toContain("Error: disk full");
  expect(body((await b.folder())["Note.md"])).toBe("note\n");
  expect(body((await a.folder())["Note.md"])).toBe("note\n\nmore\n");

  b.files.replace = replace;
  await b.edit("Other.md", append);
  await settle();
  expect(await b.folder()).toEqual(await a.folder());
  expect(body((await b.folder())["Note.md"])).toBe("note\n\nmore\n");
});

describe("three devices, another program and time offline end with the same folder and nothing lost", () => {
  test.each([4, 6, 14, 37, 39, 57, 87, 88])("seed %i", async (seed) => {
    expect((await fuzz(seed, 80)).problems).toEqual([]);
  });

  test.each([5, 13])("in folders on disk with the watcher, seed %i", async (seed) => {
    expect((await fuzz(seed, 80, { disk: true })).problems).toEqual([]);
  });
});

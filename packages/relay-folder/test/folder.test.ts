import { afterEach, describe, expect, test } from "bun:test";

import { memoryVaultFiles } from "@lydie/bridge-fs/memory";
import { decodeClient, place, SyncClient, TREE, treePlacement } from "@lydie/relay";
import type { Place, Placement } from "@lydie/relay";
import { append, pushRaw, TestRelay } from "@lydie/relay/testing";

import { materialise } from "../src/index.ts";
import { landedOf } from "../src/rows.ts";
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

test("a page that cannot be read keeps its file as it was, and the rest goes on, also after a restart", async () => {
  const { relay, a, b, settle } = await devices({ "Note.md": "note\n", "Other.md": "other\n" });
  const id = idAt(a, "Note");
  const before = (await b.folder())["Note.md"];
  await pushRaw(relay, "eve", id, new Uint8Array([3, 0xff]));
  await a.edit("Other.md", (text) => `${text}\nmore\n`);
  await settle();
  for (const d of [a, b]) {
    expect(d.client.isUnreadable(id)).toBe(true);
    expect((await d.folder())["Note.md"]).toBe(before);
    expect(body((await d.folder())["Other.md"])).toBe("other\n\nmore\n");
  }
  // What someone writes in the file waits for the page.
  await b.edit("Note.md", (text) => `${text}\nmine\n`);
  await settle();
  await b.stop();
  await b.start();
  b.online();
  await settle();
  expect(body((await b.folder())["Note.md"])).toBe("note\n\nmine\n");
  expect(Object.keys(await b.folder()).sort()).toEqual(["Note.md", "Other.md"]);
  expect((await a.folder())["Note.md"]).toBe(before);

  relay.takeOut(id, "eve");
  await settle();
  for (const d of [a, b]) {
    expect(d.errors).toEqual([]);
    expect(body((await d.folder())["Note.md"])).toBe("note\n\nmine\n");
    expect(Object.keys(await d.folder()).sort()).toEqual(["Note.md", "Other.md"]);
  }
});

test("a page that cannot be read is moved with its file, and one that came so has none until it can", async () => {
  const { relay, a, b, settle } = await devices({ "Note.md": "note\n", "Folder/In.md": "in\n" });
  const id = idAt(a, "Note");
  const before = (await b.folder())["Note.md"];
  await pushRaw(relay, "eve", id, new Uint8Array([3, 0xff]));
  await settle();
  await b.edit("Note.md", (text) => `${text}\nmine\n`);
  await settle();
  const mover = new SyncClient();
  mover.connect(relay.transport("mover"));
  await mover.whenIdle();
  place(mover.doc(TREE), id, { parent: idAt(a, "Folder") });
  await mover.whenIdle();
  mover.disconnect();
  await settle();
  expect(await a.folder()).toMatchObject({ "Folder/Note.md": before });
  expect(await b.folder()).toMatchObject({ "Folder/Note.md": `${before}\nmine\n` });
  for (const d of [a, b]) expect(Object.keys(await d.folder())).not.toContain("Note.md");
  const c = await joinDevice("c", relay);
  open.push(c);
  await quiesce(relay, [a, b, c]);
  expect(Object.keys(await c.folder())).toEqual(["Folder/In.md"]);
  relay.takeOut(id, "eve");
  await quiesce(relay, [a, b, c]);
  for (const d of [a, b, c]) {
    expect(await d.folder()).toMatchObject({ "Folder/Note.md": `${before}\nmine\n` });
    expect(await d.folder()).toEqual(await a.folder());
    expect(d.errors).toEqual([]);
  }
});

describe("a page this device may only view or comment on", () => {
  test.each(["view", "comment"] as const)(
    "%s: an edit is put back and kept as a copy here, and none is refused",
    async (level) => {
      const { relay, a, b, settle } = await devices({
        "Note.md": "note\n",
        "Folder/Other.md": "other\n",
      });
      const id = idAt(a, "Note");
      relay.setLevel("b", id, level);
      await settle();
      const before = await a.folder();

      await b.edit("Note.md", (text) => text.replace("note", "outside"));
      await settle();
      await b.vault.runtime.ops.doc.updateBody({ id, markdown: "in the app\n" });
      await settle();
      await b.vault.runtime.ops.doc.rename({ id, title: "Renamed" });
      await b.vault.runtime.ops.doc.move({ id, parentId: idAt(b, "Folder") });
      await settle();
      await b.vault.runtime.ops.doc.delete({ id });
      await settle();
      await b.files.remove("Note.md");
      await settle();

      expect(relay.refusals).toBe(0);
      expect(await a.folder()).toEqual(before);
      const {
        [b.conflicts[0]!.conflictPath]: first,
        [b.conflicts[1]!.conflictPath]: second,
        ...rest
      } = await b.folder();
      expect(rest).toEqual(before);
      expect([body(first), body(second)]).toEqual(["outside\n", "in the app\n"]);
      expect(b.conflicts).toHaveLength(2);
    },
  );

  test("a rename does not rewrite its links, and what it is renamed to elsewhere arrives", async () => {
    const { relay, a, b, settle } = await devices({
      "Note.md": "see [[Other]]\n",
      "Other.md": "other\n",
    });
    relay.setLevel("b", idAt(a, "Note"), "view");
    await settle();
    await b.vault.runtime.ops.doc.rename({ id: idAt(b, "Other"), title: "New" });
    await settle();
    expect([relay.refusals, b.conflicts.length]).toEqual([0, 0]);
    expect(body((await b.folder())["Note.md"])).toBe("see [[Other]]\n");
    await a.vault.runtime.ops.doc.rename({ id: idAt(a, "Note"), title: "Mine" });
    await settle();
    expect(await b.folder()).toEqual(await a.folder());
    expect(Object.keys(await b.folder()).sort()).toEqual(["Mine.md", "New.md"]);
  });

  test("in a workspace it may not arrange, a new page stays here until it may", async () => {
    const { relay, a, b, settle } = await devices({ "Folder/Note.md": "note\n" });
    relay.setLevel("b", TREE, "view");
    await settle();
    await b.files.write("New/Inside.md", "new\n");
    await b.edit("Folder/Note.md", (text) => `${text}\nmore\n`);
    await b.files.move("Folder/Note.md", "Moved.md");
    await settle();
    expect(relay.refusals).toBe(0);
    // The title is the page's own, so the new name is shared; the move is not.
    expect(Object.keys(await a.folder())).toEqual(["Folder/Moved.md"]);
    expect(Object.keys(await b.folder()).sort()).toEqual(["Folder/Moved.md", "New/Inside.md"]);
    for (const d of [a, b])
      expect(body((await d.folder())["Folder/Moved.md"])).toBe("note\n\nmore\n");

    relay.setLevel("b", TREE, "full");
    await settle();
    expect(Object.keys(await a.folder()).sort()).toEqual(["Folder/Moved.md", "New/Inside.md"]);
    expect(await b.folder()).toEqual(await a.folder());
  });
});

test("what is typed after an edit was refused is in the one copy that is made of it", async () => {
  const { relay, a, settle } = await devices({ "Note.md": "note\n" });
  const id = idAt(a, "Note");
  const doc = a.client.doc(id);
  append(doc, "Refused.");
  a.client.subscribe((event) => {
    if (event.type !== "refused") return;
    if (event.refusals.every((r) => r.kind === "document" && !r.follows)) append(doc, "Typed on.");
  });
  relay.setLevel("a", id, "view");
  await settle();
  expect(a.conflicts).toHaveLength(1);
  const folder = await a.folder();
  expect(body(folder["Note.md"])).toBe("note\n");
  expect(body(folder[a.conflicts[0]!.conflictPath!])).toBe("note\n\nRefused.\n\nTyped on.\n");
});

test("an edit the relay refuses is kept as a copy, and the file says what the page does", async () => {
  const { relay, a, b, settle } = await devices({ "Note.md": "note\n" });
  b.offline();
  await b.edit("Note.md", (text) => text.replace("note", "mine"));
  await b.vault.bridge.idle();
  await b.peer.settle();
  relay.setLevel("b", idAt(a, "Note"), "view");
  await a.edit("Note.md", (text) => `${text}\nmore\n`);
  await quiesce(relay, [a]);
  b.online();
  await settle();
  expect(relay.refusals).toBe(1);
  const { [b.conflicts[0]!.conflictPath]: copy, ...rest } = await b.folder();
  expect(body(copy)).toBe("mine\n\nmore\n");
  expect(rest).toEqual(await a.folder());
  expect(body(rest["Note.md"])).toBe("note\n\nmore\n");
});

describe("a page taken from this device", () => {
  test("goes to the trash here alone, without the pages under it, and comes back", async () => {
    const { relay, a, b, settle } = await devices({
      "Note.md": "note\n",
      "Note/Child.md": "child\n",
    });
    const id = idAt(a, "Note");
    const before = await a.folder();
    relay.setLevel("b", id, "none");
    await settle();
    const { ".trash/Note.md": trashed, ...rest } = await b.folder();
    expect(trashed).toBe(before["Note.md"]!);
    expect(rest).toEqual({ "Child.md": before["Note/Child.md"]! });
    expect(await a.folder()).toEqual(before);

    await a.edit("Note.md", (text) => `${text}\nmore\n`);
    relay.setLevel("b", id, "edit");
    await settle();
    expect(await b.folder()).toEqual(await a.folder());
    expect([relay.refusals, b.conflicts.length]).toEqual([0, 0]);
  });

  test("leaves edits that were not sent as a copy, on this device", async () => {
    const { relay, a, b, settle } = await devices({ "Folder/Note.md": "note\n" });
    b.offline();
    await b.edit("Folder/Note.md", (text) => text.replace("note", "on the train"));
    await b.vault.bridge.idle();
    await b.peer.settle();
    for (const path of ["Folder", "Folder/Note"]) relay.setLevel("b", idAt(a, path), "none");
    b.online();
    await settle();
    const live = Object.entries(await b.folder()).filter(([path]) => !path.startsWith(".trash/"));
    expect(live.map(([path, text]) => [path, body(text)])).toEqual([
      [b.conflicts[0]!.conflictPath, "on the train\n"],
    ]);
    expect(Object.keys(await a.folder())).toEqual(["Folder/Note.md"]);
  });
});

describe("what belongs together is sent all or nothing", () => {
  test("a page with its place, and a move with the folder it goes into", async () => {
    const { relay, a, settle } = await devices({ "Note.md": "note\n" });
    const note = idAt(a, "Note");
    const pushes: { atomic: boolean; docs: string[] }[] = [];
    a.offline();
    a.client.connect((handlers) => {
      const link = relay.transport("a")(handlers);
      return {
        ...link,
        send(bytes) {
          const message = decodeClient(bytes);
          if (message.type === "push") {
            pushes.push({ atomic: message.atomic, docs: message.items.map((i) => i.doc).sort() });
          }
          link.send(bytes);
        },
      };
    });
    await settle();
    await a.files.move("Note.md", "New/Note.md");
    await settle();
    const created = pushes.find((p) => p.docs.includes(idAt(a, "New")))!;
    expect(created).toEqual({ atomic: true, docs: [idAt(a, "New"), TREE].sort() });
    // The move is in the same push: no later one touches the tree.
    expect(pushes.filter((p) => p.docs.includes(TREE))).toEqual([created]);
    expect(pushes.flatMap((p) => p.docs)).not.toContain(note);
  });

  test("a create the relay will not place is taken back whole, and stays in the folder", async () => {
    const { relay, a, b, settle } = await devices({ "Note.md": "note\n" });
    b.offline();
    await b.files.write("New.md", "new\n");
    await b.vault.bridge.idle();
    await b.peer.settle();
    const id = idAt(b, "New");
    relay.setLevel("b", TREE, "view");
    b.online();
    await settle();
    expect([relay.refusals, b.client.has(id)]).toEqual([1, false]);
    expect(Object.keys(await a.folder())).toEqual(["Note.md"]);
    expect(body((await b.folder())["New.md"])).toBe("new\n");
    expect(b.conflicts).toEqual([]);

    relay.setLevel("b", TREE, "edit");
    await settle();
    expect(body((await a.folder())["New.md"])).toBe("new\n");
    expect(await b.folder()).toEqual(await a.folder());
  });
});

describe("a device that stops and starts again", () => {
  test.each([false, true])(
    "with edits not sent and others not seen, killed: %p",
    async (killed) => {
      const { relay, a, b, settle } = await devices({
        "Both.md": "top\n\nmiddle\n\nend\n",
        "Gone.md": "gone\n",
        "Here.md": "here\n",
        "Purged.md": "purged\n",
      });
      await b.vault.runtime.ops.doc.delete({ id: idAt(b, "Purged") });
      await settle();
      await b.vault.runtime.ops.doc.purge({ id: b.vault.bridge.idOf(".trash/Purged")! });
      await settle();
      await b.client.save();
      b.offline();
      await b.edit("Both.md", (text) => text.replace("top", "top from b"));
      await b.vault.runtime.ops.doc.create({
        workspaceId: WORKSPACE_ID,
        title: "New",
        markdown: "new\n",
      });
      if (!killed) {
        await b.vault.bridge.idle();
        await b.peer.settle();
      }
      await b.stop({ killed });

      await a.edit("Both.md", (text) => text.replace("end", "end from a"));
      await a.vault.runtime.ops.doc.rename({ id: idAt(a, "Here"), title: "There" });
      await a.vault.runtime.ops.doc.delete({ id: idAt(a, "Gone") });
      await quiesce(relay, [a]);
      // Another program, while the app is closed.
      await b.edit("Both.md", (text) => text.replace("middle", "middle from b"));
      await b.files.write("Outside.md", "outside\n");
      await b.start();
      b.online();
      await settle();

      const folder = await a.folder();
      expect(body(folder["Both.md"])).toBe("top from b\n\nmiddle from b\n\nend from a\n");
      const live = Object.keys(folder).filter((path) => !path.startsWith(".trash/"));
      expect(live.sort()).toEqual(["Both.md", "New.md", "Outside.md", "There.md"]);
      const { ".trash/Purged.md": purged, ...rest } = folder;
      expect(body(purged)).toBe("purged\n");
      expect(await b.folder()).toEqual(rest);
      expect([...a.conflicts, ...b.conflicts]).toEqual([]);
      expect(relay.refusals).toBe(0);
    },
  );

  test("a note restored and deleted just before a kill is in the trash, one deleted while closed is gone", async () => {
    const { a, b, settle } = await devices({ "Note.md": "note\n" });
    const id = idAt(a, "Note");
    await a.vault.runtime.ops.doc.delete({ id });
    await settle();
    await b.client.save();
    b.offline();
    await b.vault.runtime.ops.doc.restore({ id });
    await b.files.remove("Note.md");
    await b.stop({ killed: true });
    await b.start();
    b.online();
    await settle();
    expect(body((await b.folder())[".trash/Note.md"])).toBe("note\n");

    await b.stop();
    await b.files.remove(".trash/Note.md");
    await b.start();
    b.online();
    await settle();
    expect(await b.folder()).toEqual({});
    expect(Object.keys(await a.folder())).toEqual([".trash/Note.md"]);
  });

  test("killed as soon as the relay has its edit, and another's is in its folder: each is there once", async () => {
    const { relay, a, b, settle } = await devices({ "Mine.md": "mine\n", "Theirs.md": "theirs\n" });
    const more = (text: string) => `${text}\nmore\n`;
    const until = async (done: () => boolean | Promise<boolean>) => {
      while (!(await done())) await new Promise((resolve) => setImmediate(resolve));
    };
    const { head } = relay;
    await b.edit("Mine.md", more);
    await until(() => relay.head > head);
    await b.stop({ killed: true });
    await b.start();
    b.online();
    await settle();
    await a.edit("Theirs.md", more);
    await until(async () => (await b.files.readText("Theirs.md"))!.includes("more"));
    await b.stop({ killed: true });
    await b.start();
    b.online();
    await settle();
    for (const d of [a, b]) {
      const folder = await d.folder();
      expect(body(folder["Mine.md"])).toBe("mine\n\nmore\n");
      expect(body(folder["Theirs.md"])).toBe("theirs\n\nmore\n");
    }
  });

  test("still knows what is only here and what was taken from it", async () => {
    const { relay, a, b, settle } = await devices({ "Read.md": "read\n", "Taken.md": "taken\n" });
    relay.setLevel("b", idAt(a, "Read"), "view");
    await settle();
    await b.edit("Read.md", (text) => text.replace("read", "mine"));
    relay.setLevel("b", idAt(a, "Taken"), "none");
    await settle();
    const [ours, theirs] = [await b.folder(), await a.folder()];
    expect(Object.keys(ours).sort()).toEqual(
      [".trash/Taken.md", b.conflicts[0]!.conflictPath, "Read.md"].sort(),
    );
    await b.stop();
    await b.start();
    b.online();
    await settle();
    expect(await b.folder()).toEqual(ours);
    expect(await a.folder()).toEqual(theirs);
    expect(relay.refusals).toBe(0);
  });
});

describe("an earlier run ended while a change was on its way into the folder", () => {
  const page = { id: "p", parentId: null, title: "Note", sortKey: "a", trashed: false };
  const document = { ...page, text: "one\n\ntwo\n" };
  const coming = { ...page, title: "New", text: "one\n\ntwo\n\ntheirs\n" };
  const row = { kind: "coming" as const, document, coming };

  test("it had landed, and another program went on from it", () => {
    const now = { ...coming, sortKey: "b", text: "mine one\n\ntwo\n\ntheirs\n" };
    expect(landedOf(row, now)).toEqual(coming);
  });

  test("it had not", () => {
    const now = { ...document, text: "one\n\ntwo\n\nmine\n" };
    expect(landedOf(row, now)).toEqual(document);
  });
});

describe("three devices, another program and time offline end with the same folder and nothing lost", () => {
  test.each([4, 6, 14, 37, 39, 57, 87, 88])("seed %i", async (seed) => {
    expect((await fuzz(seed, 80)).problems).toEqual([]);
  });

  test.each([5, 13])("in folders on disk with the watcher, seed %i", async (seed) => {
    expect((await fuzz(seed, 80, { disk: true })).problems).toEqual([]);
  });
});

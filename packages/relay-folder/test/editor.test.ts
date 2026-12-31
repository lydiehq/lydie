// An editor and a folder on one device, over one client.
import { afterEach, expect, test } from "bun:test";

import { createRelayCollab, fileText } from "@lydie/relay";
import type { RelayDocument } from "@lydie/relay";
import { append, TestRelay, textOf } from "@lydie/relay/testing";

import { cleanup, joinDevice, publish, quiesce } from "./device.ts";
import type { Device } from "./device.ts";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  cleanup();
});

async function start(text = "note\n") {
  const relay = new TestRelay(8);
  const a = await publish("a", relay, { "Note.md": text, "Other.md": "other\n" });
  closers.push(() => a.close());
  await quiesce(relay, [a]);
  const b = await joinDevice("b", relay);
  closers.push(() => b.close());
  const settle = () => quiesce(relay, [a, b]);
  await settle();
  const id = a.vault.bridge.idOf("Note.md".replace(".md", ""))!;
  const open = (d: Device): RelayDocument => {
    const pool = createRelayCollab({ client: d.client });
    closers.push(() => pool.close());
    return pool.open(id);
  };
  return { relay, a, b, id, settle, open };
}
const body = (text: string | undefined) => text?.replace(/^---\n[\s\S]*?\n---\n/, "");
const noteOf = async (d: Device) => body((await d.folder())["Note.md"]);

test("what is typed in the editor is in this device's own file, and in everyone's", async () => {
  const { a, b, settle, open } = await start();
  const page = open(a);
  append(page.ydoc, "Typed here.");
  await settle();
  expect(await noteOf(a)).toBe("note\n\nTyped here.\n");
  expect(await noteOf(b)).toBe("note\n\nTyped here.\n");
  // Offline just as well.
  a.offline();
  append(page.ydoc, "On the train.");
  await a.peer.settle();
  expect(await noteOf(a)).toBe("note\n\nTyped here.\n\nOn the train.\n");
  a.online();
  await settle();
  expect(await b.folder()).toEqual(await a.folder());
  expect(a.conflicts).toEqual([]);
});

test("what another program writes into the file is in the editor's document, which stays the same one", async () => {
  const { a, b, id, settle, open } = await start("one\n\ntwo\n");
  const page = open(a);
  await a.edit("Note.md", (text) => text.replace("two", "two, by hand"));
  await settle();
  expect(a.client.doc(id)).toBe(page.ydoc);
  expect(body(fileText(page.ydoc))).toBe("one\n\ntwo, by hand\n");
  expect(await noteOf(b)).toBe("one\n\ntwo, by hand\n");

  // Both at once, in one page.
  append(page.ydoc, "typed");
  await a.edit("Note.md", (text) => text.replace("one", "one, by hand"));
  await settle();
  for (const d of [a, b]) expect(await noteOf(d)).toBe("one, by hand\n\ntwo, by hand\n\ntyped\n");
  expect([...a.conflicts, ...b.conflicts]).toEqual([]);
  expect([...a.errors, ...b.errors]).toEqual([]);
});

test("the same words changed in the editor and in the file: the page keeps the editor's, the file's are a copy", async () => {
  const { a, b, settle, open } = await start("Meet at noon.\n");
  const page = open(a);
  const text = textOf(page.ydoc, 0);
  text.insert(8, "high ");
  await a.edit("Note.md", (file) => file.replace("noon", "midnight"));
  await settle();
  expect(await noteOf(a)).toBe("Meet at high noon.\n");
  expect(a.conflicts).toHaveLength(1);
  expect(body((await a.folder())[a.conflicts[0]!.conflictPath!])).toBe("Meet at midnight.\n");
  expect(await b.folder()).toEqual(await a.folder());
});

test("a page typed in and closed at once, and a title set in the document, reach the folder", async () => {
  const { a, b, id, settle, open } = await start();
  const page = open(a);
  append(page.ydoc, "Last words.");
  page.release();
  await settle();
  expect(a.client.openCount).toBeLessThanOrEqual(1);
  expect(await noteOf(a)).toBe("note\n\nLast words.\n");
  a.client.change(id, (ydoc) => ydoc.getMap("meta").set("title", "Renamed"));
  await settle();
  for (const d of [a, b])
    expect(Object.keys(await d.folder()).sort()).toEqual(["Other.md", "Renamed.md"]);
});

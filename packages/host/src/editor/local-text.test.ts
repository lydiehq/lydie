import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { schema } from "@lydie/markdown";
import { Session } from "@lydie/plume";
import { lydiePreset } from "@lydie/plume-lydie";
import { createLiveCache, queries } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { openLocalWorkspace } from "../local-workspace.ts";
import { openLocalText } from "./local-text.ts";
import type { LocalView } from "./local-text.ts";

const ends: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});

async function until(check: () => Promise<boolean> | boolean) {
  const deadline = Date.now() + 10_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

async function phone(markdown: string) {
  const dir = mkdtempSync(join(tmpdir(), "lydie-text-"));
  ends.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  ends.push(() => store.close());
  const { runtime, workspaceId } = await openLocalWorkspace(store);
  const live = createLiveCache(store);
  ends.push(() => live.close());
  const { id } = await runtime.execute("doc.create", { workspaceId, title: "Page", markdown });
  const stored = async () => (await store.query(queries.getDoc(id)))[0]!.body!.markdown;
  return { core: { store, runtime, live, hosted: null }, id, stored };
}

// The native view, with the engine it runs.
function view() {
  let engine: Session | null = null;
  let isDirty = false;
  const changes = () => {
    if (!isDirty) return null;
    isDirty = false;
    return JSON.stringify(engine!.changes());
  };
  return {
    isClosed: false,
    text: () => engine?.blocks.map((block) => block.text).join("\n") ?? "",
    type(text: string) {
      const block = engine!.blocks[0]!;
      const at = { block: block.key, offset: block.text.length };
      const { rev } = engine!.snapshot();
      engine!.dispatch({ type: "edit", from: at, to: at, text, applied: false, rev });
      isDirty = true;
    },
    async load(json: string) {
      if (isDirty) return { loaded: false, changes: changes() };
      engine = new Session({
        ...lydiePreset(schema, { mac: true }),
        schema,
        doc: JSON.parse(json),
        mac: true,
      });
      return { loaded: true, changes: null };
    },
    flush: async () => changes(),
    whole: () => JSON.stringify(engine!.state.doc.toJSON()),
    document: async (): Promise<string | null> => null,
    async close() {
      this.isClosed = true;
    },
  } satisfies LocalView & Record<string, unknown>;
}

function open(at: Awaited<ReturnType<typeof phone>>) {
  const shown = view();
  const errors: string[] = [];
  const text = openLocalText(at.core as never, at.id, shown, {
    onChange() {},
    onError: (message) => errors.push(message),
    retryMs: 5,
  });
  return { shown, text, errors };
}

test("what was typed last is stored as the page is left, before the view goes", async () => {
  const at = await phone("Hello\n");
  const { shown, text } = open(at);
  await until(() => text.state().shown);
  shown.type(" there");
  await text.leaves("removed");
  expect(await at.stored()).toBe("Hello there\n");
  expect(shown.isClosed).toBe(true);
});

test("a body that could not be written is written later, and shown when the page is opened again", async () => {
  const at = await phone("Hello\n");
  const { runtime } = at.core;
  const first = open(at);
  await until(() => first.text.state().shown);
  at.core.runtime = {
    ...runtime,
    execute: async () => Promise.reject(new Error("The disk is full")),
  } as never;
  first.shown.type(" there");
  await first.text.leaves("removed");
  expect(first.errors).toEqual(["The disk is full"]);
  expect(await at.stored()).toBe("Hello\n");

  at.core.runtime = runtime;
  const again = open(at);
  await until(() => again.text.state().shown);
  expect(again.shown.text()).toBe("Hello there");
  await again.text.leaves("removed");
  expect(await at.stored()).toBe("Hello there\n");
});

test("what could not be written is said once, and written by itself as soon as it can be", async () => {
  const at = await phone("Hello\n");
  const { runtime } = at.core;
  const { shown, text, errors } = open(at);
  await until(() => text.state().shown);
  const full = async () => Promise.reject(new Error("The disk is full"));
  at.core.runtime = { ...runtime, execute: full } as never;
  shown.type(" there");
  text.changed((await shown.flush())!);
  await until(() => text.state().unsaved === "The disk is full");
  shown.type(", you");
  text.changed((await shown.flush())!);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(errors).toEqual(["The disk is full"]);
  expect(await at.stored()).toBe("Hello\n");

  at.core.runtime = runtime;
  await until(() => text.state().unsaved === null);
  expect(await at.stored()).toBe("Hello there, you\n");
  await text.leaves("removed");
});

test("a view that cannot say what changed is asked for all of its document", async () => {
  const at = await phone("Hello\n");
  const { shown, text, errors } = open(at);
  await until(() => text.state().shown);
  shown.type(" there");
  shown.document = async () => shown.whole();
  // As the iPhone app says it (PageText.swift).
  text.changed('{"replacements":[],"count":-1}');
  await until(async () => (await at.stored()) !== "Hello\n" || errors.length > 0);
  expect(errors).toEqual([]);
  expect(await at.stored()).toBe("Hello there\n");
});

test("a change from elsewhere is shown, but not over what is being typed", async () => {
  const at = await phone("Hello\n");
  const { shown, text } = open(at);
  await until(() => text.state().shown);
  const change = (markdown: string) =>
    at.core.runtime.execute("doc.updateBody", { id: at.id, markdown });
  await change("From elsewhere\n");
  await until(() => shown.text() === "From elsewhere");
  shown.type("!");
  await change("Again\n");
  await until(async () => (await at.stored()) === "From elsewhere!\n");
  expect(shown.text()).toBe("From elsewhere!");
  await text.leaves("removed");
});

test("a page that takes long to write is not written once for each time something was typed meanwhile", async () => {
  const at = await phone("Hello\n");
  const { runtime } = at.core;
  const { shown, text } = open(at);
  await until(() => text.state().shown);
  let written = 0;
  let finish = () => {};
  const slow = new Promise<void>((resolve) => (finish = resolve));
  at.core.runtime = {
    ...runtime,
    execute: async (...call: Parameters<typeof runtime.execute>) => {
      written++;
      await slow;
      return runtime.execute(...call);
    },
  } as never;
  for (const word of [" there", ",", " how", " are", " you"]) {
    shown.type(word);
    text.changed((await shown.flush())!);
    await until(() => written > 0);
  }
  finish();
  await text.leaves("covered");
  expect(await at.stored()).toBe("Hello there, how are you\n");
  expect(written).toBe(2);
  await text.leaves("removed");
});

test("what waited for a later change is written also when that one cannot be saved", async () => {
  const at = await phone("Hello\n");
  const { shown, text, errors } = open(at);
  await until(() => text.state().shown);
  shown.type(" there");
  const typed = (await shown.flush())!;
  text.changed(typed);
  // It does not fit, and the view has no document to give.
  text.changed(JSON.stringify({ replacements: [], count: -1 }));
  await until(async () => (await at.stored()) === "Hello there\n");
  // Said once the write has ended, which is after it can be read.
  await until(() => errors.length > 0);
  expect(errors).toHaveLength(1);
  await text.leaves("removed");
});

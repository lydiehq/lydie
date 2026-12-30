import { afterEach, expect, spyOn, test } from "bun:test";

import { getLydieSchema } from "@lydie/editor/schema";
import { uuid } from "@lydie/runtime";
import { toBase64 } from "@lydie/store";
import { createRelay, plainText } from "@lydie/sync/pages";
import type { ReplicaAnswer } from "@lydie/sync/pages";
import type { Schema } from "prosemirror-model";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { assembleCore } from "../src/core-host.ts";
import { hostedSchema } from "../src/engine/hosted.ts";
import { createPage } from "../src/pages.ts";
import { createPhone, NativeView, WebEditor } from "./phone.ts";
import type { Phone } from "./phone.ts";
import { until } from "./until.ts";

// What decides whether content fits: a type's place, its content, its marks and its attributes.
const defaults = (attrs: Record<string, { default?: unknown }> | undefined) =>
  Object.fromEntries(
    Object.entries(attrs ?? {}).map(([name, spec]) => [name, spec.default ?? null]),
  );
const shape = (schema: Schema) => ({
  nodes: Object.fromEntries(
    Object.entries(schema.nodes).map(([name, { spec }]) => [
      name,
      [
        spec.group ?? "",
        spec.content ?? "",
        spec.marks ?? null,
        !!spec.inline,
        defaults(spec.attrs),
      ],
    ]),
  ),
  marks: Object.fromEntries(
    Object.entries(schema.marks).map(([name, { spec }]) => [name, defaults(spec.attrs)]),
  ),
});

const original = NativeView.prototype.open;
const cleanups: (() => unknown)[] = [];
const phones: Phone[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const phone of phones.splice(0)) await phone.dispose();
});

// What a replica that typed into the first paragraph would say.
function answerTyping(ydoc: Y.Doc, text: string): ReplicaAnswer {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc));
  const before = Y.encodeStateVector(copy);
  const first = copy.getXmlFragment("default").get(0) as Y.XmlElement;
  (first.get(0) as Y.XmlText).insert(0, text);
  const yjs = [toBase64(Y.encodeStateAsUpdate(copy, before))];
  return { yjs, awareness: [], editable: true, reason: null, gap: false };
}

// The app's document with these paragraphs, someone on the web in it, and a native view on it.
async function relayed(...paragraphs: string[]) {
  return relayedFrom(undefined, ...paragraphs);
}

// `stored`: what this phone has of the page, given the document.
async function relayedFrom(
  stored: ((ydoc: Y.Doc) => Promise<Uint8Array[]>) | undefined,
  ...paragraphs: string[]
) {
  const ydoc = new Y.Doc();
  const elements = paragraphs.map((text) => {
    const element = new Y.XmlElement("paragraph");
    element.insert(0, [new Y.XmlText(text)]);
    return element;
  });
  ydoc.getXmlFragment("default").insert(0, elements);
  const awareness = new Awareness(ydoc);
  awareness.setLocalState(null);
  const web = new WebEditor(ydoc);
  const view = new NativeView();
  const relay = createRelay({
    ydoc,
    awareness,
    user: { name: "Maya", color: "#0090ff" },
    replica: view,
    editable: true,
    stored: stored?.(ydoc),
    onChange: () => {},
  });
  view.attached = { ...relay, detach: () => relay.close() };
  cleanups.push(async () => {
    await relay.close();
    web.destroy();
    awareness.destroy();
  });
  await until(() => relay.state().kind === "open", "the replica");
  return { web, view, relay, ydoc };
}

test("the native editor's schema is the web editor's, so no page of the web's is read-only for it", () => {
  expect(shape(hostedSchema)).toEqual(shape(getLydieSchema() as unknown as Schema));
});

test("the page's state crosses to the native view once", async () => {
  const { view } = await relayed("one");
  expect(view.calls).toEqual(["open"]);
});

test("a page opens from its stored updates, and gets what they lack", async () => {
  let given: Parameters<NativeView["open"]>[0] | undefined;
  const open = spyOn(NativeView.prototype, "open").mockImplementation(function (
    this: NativeView,
    config,
  ) {
    given = config;
    return original.call(this, config);
  });
  cleanups.push(() => open.mockRestore());
  const { view, relay } = await relayedFrom(
    async (ydoc) => {
      const copy = [Y.encodeStateAsUpdate(ydoc)];
      const element = new Y.XmlElement("paragraph");
      element.insert(0, [new Y.XmlText("since")]);
      ydoc.getXmlFragment("default").push([element]);
      return copy;
    },
    "one",
    "two",
  );
  await until(() => view.texts.length === 3, "what came after the copy");
  expect(view.texts).toEqual(["one", "two", "since"]);
  expect([given?.updates?.length, given?.state]).toEqual([1, undefined]);
  view.type("since", "!");
  await relay.flush();
  expect(view.calls.filter((call) => call === "open")).toHaveLength(1);
});

test("a page whose copy cannot be read opens from its document", async () => {
  const { view } = await relayedFrom(() => Promise.reject(new Error("unreadable")), "one");
  expect(view.texts).toEqual(["one"]);
});

test("a burst from the server behind a slow view goes in order, in few calls that never overlap", async () => {
  const { web, view, relay } = await relayed("one");
  view.calls.length = 0;
  let answer = () => {};
  view.hold = new Promise((resolve) => (answer = () => resolve(undefined)));
  let line = "one";
  for (const char of " two three four") {
    web.type(line, char);
    line += char;
    // Each its own turn, as messages from a socket are.
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  answer();
  await relay.flush();
  await until(() => view.texts[0] === "one two three four", "the server's text in the view");
  expect(view.overlapped).toBe(false);
  expect(view.calls.filter((call) => call === "applyUpdates").length).toBeLessThan(6);
});

test("a change that comes just as the relay runs out of work reaches the view", async () => {
  const quiet = { yjs: [], awareness: [], editable: true, reason: null, gap: false };
  for (let turns = 0; turns < 12; turns++) {
    const ydoc = new Y.Doc();
    const text = ydoc.getText("t");
    const seen: number[] = [];
    let asked = 0;
    const relay = createRelay({
      ydoc,
      awareness: new Awareness(ydoc),
      user: { name: "Ada", color: "#0090ff" },
      editable: true,
      onChange() {},
      replica: {
        open: async () => quiet,
        applyUpdates: async (updates) => {
          seen.push(updates.length);
          if (asked++ === 0) {
            // As many steps of the same turn after the answer as `turns`.
            let later = Promise.resolve();
            for (let i = 0; i < turns; i++) later = later.then(() => {});
            void later.then(() => text.insert(0, "second "));
          }
          return quiet;
        },
        applyAwareness: async () => quiet,
        tick: async () => quiet,
        stateVector: async () => toBase64(Y.encodeStateVector(ydoc)),
        state: async () => toBase64(Y.encodeStateAsUpdate(new Y.Doc())),
        close: async () => quiet,
      },
    });
    cleanups.push(() => relay.close());
    await until(() => relay.state().kind === "open", "the page");
    text.insert(0, "first ");
    // Its next tick, which would bring it too, is ten seconds away.
    await until(() => seen.length === 2, `the change after ${turns} turns`, 3_000);
  }
});

test("what was typed while events were lost is fetched by a flush, and by the next edit that arrives", async () => {
  const { web, view, relay } = await relayed("one");
  view.type("one", "!");
  view.delivers = false;
  view.type("one!", " lost");
  expect(web.texts).toEqual(["one!"]);
  await relay.flush();
  expect(web.texts).toEqual(["one! lost"]);

  view.type("one! lost", " again");
  view.delivers = true;
  view.type("one! lost again", ".");
  await until(() => web.texts[0] === "one! lost again.", "the lost edit");
});

test("a view that missed an update gets the difference", async () => {
  const { web, view } = await relayed("one");
  const { applyUpdates } = view;
  let missed = 0;
  view.applyUpdates = async (updates) => {
    if (missed++ > 0) return applyUpdates(updates);
    const nothing = { yjs: [], awareness: [], editable: true, reason: null, gap: false };
    return nothing satisfies ReplicaAnswer;
  };
  web.type("one", " two");
  await until(() => missed === 1, "the update that is lost");
  web.type("one two", " three");
  await until(() => view.texts[0] === "one two three", "both updates in the view");
});

test("a page that becomes read-only while someone types keeps what was typed and takes no more", async () => {
  const { web, view, relay, ydoc } = await relayed("one");
  view.delivers = false;
  view.type("one", " typed");
  relay.setEditable(false);
  await until(() => view.calls.includes("close") && view.texts[0] === "one typed", "a new replica");
  await relay.flush();
  expect(web.texts).toEqual(["one typed"]);
  // Whatever a replica opened to be read sends, the page does not take it.
  view.attached!.received(answerTyping(ydoc, "forged"));
  await relay.flush();
  expect(web.texts).toEqual(["one typed"]);
});

test("a page the engine would change by reading it opens read-only, and gives nothing back", async () => {
  const { web, ydoc } = await relayed("one");
  const strict = new NativeView();
  const reason = "reading the page changed it";
  const { open } = strict;
  strict.open = async (config) =>
    Object.assign(await open.call(strict, config), { editable: false, reason });
  const second = createRelay({
    ydoc,
    awareness: new Awareness(ydoc),
    user: { name: "Maya", color: "#0090ff" },
    replica: strict,
    editable: true,
    onChange: () => {},
  });
  await until(() => second.state().kind === "open", "the second replica");
  expect(second.state()).toEqual({ kind: "open", unsupported: "reading the page changed it" });
  second.received(answerTyping(ydoc, "changed"));
  await second.close();
  expect(web.texts).toEqual(["one"]);
});

test("a view that is gone when someone else edits still gives up its last text, and is closed", async () => {
  const { web, view, relay } = await relayed("one", "two");
  view.delivers = false;
  view.type("one", " last");
  // The replica outlives the view it was shown in.
  view.applyUpdates = () => Promise.reject(new Error("The view is gone"));
  web.type("two", " theirs");
  await until(() => relay.state().kind === "failed", "the failure");
  await relay.flush();
  expect(web.texts).toEqual(["one last", "two theirs"]);
  expect(view.calls.filter((call) => call === "close")).toHaveLength(1);
  await relay.close();
  expect(view.calls.filter((call) => call === "close")).toHaveLength(1);
});

test("a flush takes the view's text before it hands over what others wrote", async () => {
  const { web, view, relay } = await relayed("one", "two");
  view.delivers = false;
  view.type("one", " last");
  view.calls.length = 0;
  web.type("two", " theirs");
  await relay.flush();
  expect(web.texts).toEqual(["one last", "two theirs"]);
  expect(view.calls).toEqual(["state"]);
  await until(() => view.texts[1] === "two theirs", "the others' text in the view");
});

test("a failed view that was opened to be read gives nothing, and is closed too", async () => {
  const { web, view, relay } = await relayed("one");
  relay.setEditable(false);
  await until(() => view.calls.filter((call) => call === "open").length === 2, "a new replica");
  await relay.flush();
  view.calls.length = 0;
  relay.failed("The engine stopped");
  await relay.flush();
  expect(view.calls).toEqual(["close"]);
  expect(web.texts).toEqual(["one"]);
});

test("a view closed while it is still opening is let go of, and does not come back", async () => {
  const view = new NativeView();
  let answer = () => {};
  view.hold = new Promise((resolve) => (answer = () => resolve(undefined)));
  const ydoc = new Y.Doc();
  const relay = createRelay({
    ydoc,
    awareness: new Awareness(ydoc),
    user: { name: "Maya", color: "#0090ff" },
    replica: view,
    editable: true,
    onChange: () => {},
  });
  await relay.close();
  expect(view.calls).toEqual(["open"]);
  answer();
  await until(() => view.calls.includes("close"), "the replica's end");
  expect(relay.state()).toEqual({ kind: "closed" });
});

test("text that was not sent when a page turns read-only is offered on the page", async () => {
  const { phone, id, session, workspaceId } = await pageMadeOffline();
  const hosted = await phone.openWorkspace(session, workspaceId);
  const body = hosted.openBody(id);
  await until(() => body.status.get().kind === "ready", "the page");
  const view = new NativeView().bind(body);
  await until(() => view.view, "the view");
  view.type("", "My last thought");
  // As sync writes them.
  await hosted.store.db.execute("UPDATE documents SET scope_id = 's1' WHERE id = ?", [id]);
  await hosted.store.db.execute(
    "INSERT INTO access_scope_members (id, scope_id, workspace_id, level) VALUES ('m1', 's1', ?, 'view')",
    [workspaceId],
  );
  await until(() => body.status.get().kind === "read-only", "reading only");
  expect(body.status.get()).toMatchObject({ reason: "access", unsent: true });
  expect(body.text()).toBe("My last thought");
});

test("leaving the foreground does not wait for a view that never answers", async () => {
  const { phone, id, session, workspaceId } = await pageMadeOffline();
  const hosted = await phone.openWorkspace(session, workspaceId);
  const body = hosted.openBody(id);
  await until(() => body.status.get().kind === "ready", "the page");
  const view = new NativeView().bind(body);
  await until(() => view.view, "the view");
  view.state = () => new Promise(() => {});
  view.type("", "handed over");
  // Or this never resolves.
  await hosted.pause();
  expect(plainText(await hosted.store.yjs.load(id))).toBe("handed over");
});

test("a view that fails leaves the page's text in the app, and another can be attached", async () => {
  const { phone, id, session, workspaceId } = await pageMadeOffline();
  const hosted = await phone.openWorkspace(session, workspaceId);
  const body = hosted.openBody(id);
  await until(() => body.status.get().kind === "ready", "the page");
  const view = new NativeView().bind(body);
  await until(() => view.view, "the view");
  view.type("", "kept");
  view.attached!.failed("The engine stopped");
  const stopped = { kind: "error", message: "The engine stopped" } as const;
  expect(body.status.get()).toEqual(stopped);
  await view.attached!.detach();
  expect(body.status.get()).toEqual(stopped);
  body.retry();
  const next = new NativeView().bind(body);
  await until(() => next.view, "the second view");
  expect(next.texts).toEqual(["kept"]);
  await hosted.close();
});

test("text typed offline on a page made offline is there after the app was killed", async () => {
  const { phone, id, session, workspaceId } = await pageMadeOffline();
  const first = await phone.openWorkspace(session, workspaceId);
  const body = first.openBody(id);
  await until(() => body.status.get().kind === "ready", "the page");
  const view = new NativeView().bind(body);
  await until(() => view.view, "the view");
  view.type("", "Stored");
  // What the app does as it leaves the foreground. Nothing is closed after it.
  await first.pause();

  const restarted = phone.kill();
  phones.push(restarted);
  const second = await restarted.openWorkspace(session, workspaceId);
  const again = second.openBody(id);
  await until(() => again.status.get().kind === "ready", "the page again");
  const shown = new NativeView().bind(again);
  await until(() => shown.view, "the view again");
  expect(shown.texts).toEqual(["Stored"]);
});

async function pageMadeOffline() {
  // Nothing listens there.
  const nowhere = "http://127.0.0.1:9";
  const phone = createPhone(nowhere);
  phone.online = false;
  phones.push(phone);
  const user = { id: "u1", email: "maya@example.com", name: "Maya" };
  await phone.kv.set(`lydie.session:${nowhere}`, JSON.stringify({ token: "token", user }));
  const session = phone.launch();
  await session.load();
  const workspaceId = uuid();
  const hosted = await phone.openWorkspace(session, workspaceId);
  const core = await assembleCore(hosted, hosted);
  const { id, created } = createPage(core);
  await created;
  await core.close();
  return { phone, id, session, workspaceId };
}

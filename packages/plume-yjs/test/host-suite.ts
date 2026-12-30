import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";

import type { Update } from "@lydie/plume";
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import type { Node as PMNode } from "prosemirror-model";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";

import { decodeBase64, encodeBase64 } from "../src/base64";
import { YBinding } from "../src/binding";
import { createCollabHost } from "../src/host";
import type { YjsCheck, YjsConfig, YjsOutput } from "../src/host";
import { decodeUtf8 } from "../src/utf8";
import {
  byClient,
  editFragment,
  editView,
  Embedder,
  FROM_ENGINE,
  randomizer,
  structure,
  stuckUpdates,
} from "./exchange";
import type { Setup } from "./setup";
import { HeadlessEditor } from "./tiptap";

// The collab host's tests on one schema and preset: Plume's own (`src/host.test.ts`), and an app's.
export function hostSuite({ schema, grid, parse, docs, edited }: Setup) {
  const page = (doc: PMNode) => {
    const app = new Y.Doc();
    prosemirrorToYXmlFragment(doc, app.getXmlFragment("default"));
    return app;
  };
  const markdown = (text: string) => page(parse(text).doc);
  const open = (app: Y.Doc, config: YjsConfig = {}) =>
    new Embedder(createCollabHost({ schema, preset: grid }), app, config);
  const content = (doc: Y.Doc) => structure(doc.getXmlFragment("default"));
  const texts = (embedder: Embedder) => embedder.view.blocks.map((block) => block.text);
  const caretIn = (embedder: Embedder, text: string, offset: number) => {
    const block = embedder.view.blocks.find((shown) => shown.text === text)!.key;
    embedder.view.send({ type: "select", anchor: { block, offset }, head: { block, offset } });
  };

  const cleanups: (() => void)[] = [];
  afterEach(() => {
    setSystemTime();
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  describe("a page in two replicas", () => {
    test("random edits in the native view, in the app's document and in a web editor converge", () => {
      for (const [index, name] of edited.slice(0, 3).entries()) {
        const app = page(docs[name]!);
        const engine = open(app);
        expect(engine.opened.reason, name).toBeNull();
        // The web editor, on its own document, joined through the app's as through the server.
        const webDoc = new Y.Doc();
        Y.applyUpdate(webDoc, Y.encodeStateAsUpdate(app));
        app.on("update", (update: Uint8Array, origin) => {
          if (origin !== "web") Y.applyUpdate(webDoc, update, "app");
        });
        webDoc.on("update", (update: Uint8Array, origin) => {
          if (origin !== "app") Y.applyUpdate(app, update, "web");
        });
        const web = new HeadlessEditor(schema, webDoc.getXmlFragment("default"));
        cleanups.push(() => web.destroy());
        const random = randomizer(31 + index);
        for (let step = 0; step < 500; step++) {
          const roll = random(100);
          if (roll < 55) editView(engine.view, random);
          else if (roll < 75)
            app.transact(() => editFragment(app.getXmlFragment("default"), random));
          else {
            const ends: number[] = [];
            web.state.doc.descendants((node, pos) => {
              if (node.isTextblock) ends.push(pos + 1 + node.content.size);
            });
            const at = ends[random(ends.length || 1)];
            if (at !== undefined) web.dispatch(web.state.tr.insertText("w", at));
          }
          const wrong = engine.differences();
          if (wrong) throw new Error(`${name} step ${step}: ${wrong} differ`);
        }
        expect(content(webDoc), name).toEqual(content(app));
        expect(engine.last.gap).toBe(false);
      }
    }, 60_000);

    test("edits made on both sides while apart arrive as one batch each, and lose nothing", () => {
      const app = markdown("one\n\ntwo\n\nthree\n");
      const engine = open(app);
      caretIn(engine, "one", 3);
      engine.view.type("!");
      engine.online = false;
      for (const char of " phone") engine.view.type(char);
      engine.view.send({ type: "split" });
      engine.view.type("new");
      const [, second] = app.getXmlFragment("default").toArray() as Y.XmlElement[];
      (second!.get(0) as Y.XmlText).insert(0, "app ");
      (second!.get(0) as Y.XmlText).insert(0, "the ");
      expect(texts(engine)).toContain("two");
      engine.online = true;
      engine.flush();
      expect(texts(engine).filter(Boolean)).toEqual(["one! phone", "new", "the app two", "three"]);
      expect(engine.differences()).toBeNull();
    });

    test("an update from outside is not sent back, and one that builds on a lost one says so", () => {
      const app = markdown("one\n\ntwo\n");
      const engine = open(app);
      // The preset's trailing paragraph, with the first transaction.
      caretIn(engine, "one", 0);
      const sent = engine.sent.length;
      const told: string[] = [];
      engine.host.onUpdate = (id, update) => told.push(`${id} ${update}`);
      const first = app.getXmlFragment("default").get(0) as Y.XmlElement;
      (first.get(0) as Y.XmlText).insert(3, " more");
      expect(texts(engine)[0]).toBe("one more");
      expect(engine.sent).toHaveLength(sent);

      // The callback gets what the answer carries.
      engine.view.type("x");
      expect(engine.sent).toHaveLength(sent + 1);
      expect(told).toEqual([`${engine.id} ${engine.sent.at(-1)}`]);

      const late = new Y.Doc();
      Y.applyUpdate(late, Y.encodeStateAsUpdate(app));
      const updates: string[] = [];
      late.on("update", (update: Uint8Array) => updates.push(encodeBase64(update)));
      const text = (late.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
      text.insert(0, "1");
      text.insert(1, "2");
      const gap = JSON.parse(engine.host.applyUpdate(engine.id, updates[1]!)) as YjsOutput;
      expect(gap.gap).toBe(true);
      // What `stateVector` is for: the difference fills it.
      const vector = decodeBase64(engine.host.stateVector(engine.id));
      const missing = encodeBase64(Y.encodeStateAsUpdate(late, vector));
      const filled = JSON.parse(engine.host.applyUpdate(engine.id, missing)) as Update & YjsOutput;
      expect(filled.gap).toBe(false);
      expect((JSON.parse(engine.host.document(engine.id)) as PMNode).content).toBeDefined();
      expect(engine.host.document(engine.id)).toContain("12xone more");
    });

    test("undo takes back what was typed here and leaves the others' words", () => {
      const app = markdown("one\n\ntwo\n");
      const engine = open(app);
      caretIn(engine, "one", 3);
      expect(engine.view.last!.format.canUndo).toBe(false);
      engine.view.type("!");
      const second = app.getXmlFragment("default").get(1) as Y.XmlElement;
      (second.get(0) as Y.XmlText).insert(3, " theirs");
      engine.view.send({ type: "key", key: "Mod-z" });
      expect(texts(engine).filter(Boolean)).toEqual(["one", "two theirs"]);
      expect(engine.view.last!.format.canUndo).toBe(false);
      engine.view.send({ type: "command", name: "redo" });
      expect(texts(engine).filter(Boolean)).toEqual(["one!", "two theirs"]);
      expect(engine.differences()).toBeNull();
      expect(engine.host.changes(engine.id)).toBe("null");
    });

    test("everything deleted right after opening is deleted, and undo brings it back", () => {
      for (const text of ["only line\n", "one\n\ntwo\n", "# title\n\n- item\n"]) {
        const app = markdown(text);
        const before = content(app);
        const engine = open(app);
        engine.view.send({ type: "command", name: "selectAll" });
        engine.view.send({ type: "delete", direction: "backward", unit: "character" });
        expect(texts(engine).join("")).toBe("");
        expect(engine.last.yjs.length, text).toBeGreaterThan(0);
        expect(engine.differences(), text).toBeNull();
        // As the next person to open it finds it.
        expect(texts(open(app)).join("")).toBe("");
        engine.view.send({ type: "command", name: "undo" });
        expect(engine.differences(), text).toBeNull();
        // An app's preset may have added an empty last line.
        const filled = (embedder: Embedder) => texts(embedder).filter(Boolean);
        expect(filled(open(app)), text).toEqual(filled(open(page(parse(text).doc))));
        expect((content(app) as unknown[]).length).toBeGreaterThanOrEqual(
          (before as unknown[]).length,
        );
      }
    });

    test("a page nothing has arrived for writes nothing for an empty view, and takes what comes whole", () => {
      const app = new Y.Doc();
      const engine = open(app);
      // What a person does on an empty page without writing on it.
      for (const key of ["Backspace", "Delete", "Mod-a", "Backspace", "ArrowDown", "Mod-z"])
        engine.view.send({ type: "key", key });
      engine.view.send({ type: "command", name: "selectAll" });
      engine.view.send({ type: "delete", direction: "backward", unit: "character" });
      expect(engine.sent).toEqual([]);
      const server = markdown("First\n\nSecond\n");
      const arrived = content(server);
      Y.applyUpdate(app, Y.encodeStateAsUpdate(server));
      expect(texts(engine).filter(Boolean)).toEqual(["First", "Second"]);
      expect(content(app)).toEqual(arrived);
      expect(engine.sent).toEqual([]);
    });

    test("half a page that is emptied takes away only the half that was there", () => {
      const server = new Y.Doc();
      const updates: Uint8Array[] = [];
      server.on("update", (update: Uint8Array) => updates.push(update));
      const fragment = server.getXmlFragment("default");
      for (const words of ["First", "Second"]) {
        const line = new Y.XmlElement("paragraph");
        server.transact(() => {
          fragment.insert(fragment.length, [line]);
          line.insert(0, [new Y.XmlText(words)]);
        });
      }
      const app = new Y.Doc();
      Y.applyUpdate(app, updates[0]!);
      const engine = open(app);
      engine.view.send({ type: "command", name: "selectAll" });
      engine.view.send({ type: "delete", direction: "backward", unit: "character" });
      expect(texts(engine).join("")).toBe("");
      Y.applyUpdate(app, updates[1]!);
      expect(texts(engine).filter(Boolean)).toEqual(["Second"]);
      expect(engine.differences()).toBeNull();
    });

    test("with a find open, the page may get shorter than where its matches were", () => {
      const app = markdown("one\n\ntwo\n\nthree x\n");
      const engine = open(app);
      const last = "three x";
      caretIn(engine, last, last.length);
      engine.view.type("x");
      engine.receive(engine.host.find(engine.id, JSON.stringify({ query: "x" })));
      engine.view.send({ type: "command", name: "undo" });
      expect(engine.view.last!.find!.count).toBe(1);
      app.getXmlFragment("default").delete(1, app.getXmlFragment("default").length - 1);
      expect(engine.view.last!.find).toMatchObject({ query: "x", count: 0, at: null });
      expect(texts(engine)[0]).toBe("one");
      expect(engine.differences()).toBeNull();
    });

    test("a state in either update format, another fragment, and a page of the plain host beside it", () => {
      const host = createCollabHost({ schema, preset: grid });
      const doc = new Y.Doc();
      prosemirrorToYXmlFragment(parse("Hello\n").doc, doc.getXmlFragment("body"));
      const state = encodeBase64(Y.encodeStateAsUpdateV2(doc));
      const opened = JSON.parse(
        host.openYjs(JSON.stringify({ state, version: 2, fragment: "body" })),
      ) as Update & YjsOutput & { id: number; blocks: { text: string }[] };
      expect(opened.blocks.map((block) => block.text)).toEqual(["Hello"]);
      const plain = JSON.parse(host.open(JSON.stringify({ doc: parse("Plain\n").doc.toJSON() })));
      expect(plain.id).not.toBe(opened.id);
      expect(plain.yjs).toBeUndefined();
      host.remote(plain.id as number, "!");
      expect(JSON.parse(host.changes(plain.id as number))).not.toBeNull();
      expect(() => host.applyUpdate(plain.id as number, state)).toThrow("no Yjs page");
      expect(() => host.applyUpdate(opened.id, "not base64!")).toThrow("not base64");
    });
  });

  describe("presence", () => {
    test("carets cross both ways through the app's awareness, and go when the page closes", () => {
      const app = markdown("one\n\ntwo\n");
      const appAwareness = new Awareness(app);
      cleanups.push(() => appAwareness.destroy());
      const engine = open(app, { user: { name: "Lars", color: "#336699" } });
      const receive = (base64: string) =>
        applyAwarenessUpdate(appAwareness, decodeBase64(base64), FROM_ENGINE);
      engine.onAwareness = receive;
      for (const update of engine.opened.awareness) receive(update);
      const others = () =>
        [...appAwareness.getStates()].filter(([client]) => client !== app.clientID);
      const [client, state] = others()[0]!;
      expect(client).not.toBe(app.clientID);
      // Not while only reading.
      expect(state.user).toEqual({ name: "Lars", color: "#336699" });
      expect(state.cursor ?? null).toBeNull();
      engine.receive(engine.host.setFocused(engine.id, true));
      caretIn(engine, "two", 1);
      const type = Y.createAbsolutePositionFromRelativePosition(
        Y.createRelativePositionFromJSON(others()[0]![1].cursor.head),
        app,
      )!;
      expect((type.type as Y.XmlText).toString()).toBe("two");
      expect(type.index).toBe(1);

      // Another person, whose web editor writes the same fields.
      const ana = new Awareness(new Y.Doc());
      cleanups.push(() => ana.destroy());
      const text = (app.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
      const at = (index: number) =>
        Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index)) as unknown;
      ana.setLocalState({
        user: { name: "Ana", color: "#d4553b" },
        cursor: { anchor: at(0), head: at(2) },
      });
      const say = () => encodeBase64(encodeAwarenessUpdate(ana, [ana.clientID]));
      engine.receive(engine.host.applyAwareness(engine.id, say()));
      const shown = () =>
        (engine.view.blocks[0]!.decorations ?? []).map(({ type: kind, from, to, attrs }) => [
          kind,
          from,
          to,
          attrs.name,
        ]);
      expect(shown()).toEqual([
        ["selection", 0, 2, "Ana"],
        ["caret", 2, 2, "Ana"],
      ]);
      // Nothing of Ana's is sent on, and our own state coming back changes nothing.
      expect(engine.last.awareness).toEqual([]);
      const own = encodeBase64(encodeAwarenessUpdate(appAwareness, [client]));
      engine.receive(engine.host.applyAwareness(engine.id, own));
      expect(engine.last.awareness).toEqual([]);
      ana.setLocalState(null);
      engine.receive(engine.host.applyAwareness(engine.id, say()));
      expect(shown()).toEqual([]);

      const closed = JSON.parse(engine.host.close(engine.id)) as YjsOutput;
      for (const update of closed.awareness) receive(update);
      expect(others()).toEqual([]);
    });

    test("a tick says a quiet client is still here, and forgets one that is not", () => {
      setSystemTime(1_000_000);
      const app = markdown("one\n");
      const engine = open(app, { user: { name: "Lars" } });
      const ana = new Awareness(new Y.Doc());
      cleanups.push(() => ana.destroy());
      const text = (app.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
      const cursor = Y.relativePositionToJSON(
        Y.createRelativePositionFromTypeIndex(text, 1),
      ) as unknown;
      ana.setLocalState({ user: { name: "Ana" }, cursor: { anchor: cursor, head: cursor } });
      const say = encodeBase64(encodeAwarenessUpdate(ana, [ana.clientID]));
      engine.receive(engine.host.applyAwareness(engine.id, say));
      engine.receive(engine.host.tick(engine.id, 1_010_000));
      expect(engine.last.awareness).toEqual([]);
      expect(engine.view.blocks[0]!.decorations).toHaveLength(1);
      engine.receive(engine.host.tick(engine.id, 1_016_000));
      expect(engine.last.awareness).toHaveLength(1);
      engine.receive(engine.host.tick(engine.id, 1_031_000));
      expect(engine.view.blocks[0]!.decorations).toBeUndefined();
    });
  });

  const element = (
    name: string,
    attrs: Record<string, unknown>,
    ...children: (Y.XmlElement | Y.XmlText)[]
  ) => {
    const made = new Y.XmlElement(name);
    for (const key in attrs) made.setAttribute(key, attrs[key] as string);
    made.insert(0, children);
    return made;
  };
  const marked = (text: string, attributes: object) => {
    const made = new Y.XmlText();
    made.insert(0, text, attributes);
    return made;
  };

  // An emptied line keeps an empty text, as y-prosemirror leaves it.
  const withoutEmptyTexts = (value: unknown) =>
    JSON.parse(JSON.stringify(value), (_key, held: unknown) =>
      Array.isArray(held) ? held.filter((child) => !(Array.isArray(child) && !child.length)) : held,
    ) as unknown;

  const UNSUPPORTED: [name: string, make: () => Y.XmlElement | Y.XmlText, reason: RegExp][] = [
    [
      "an element",
      () => element("kanban", { board: "b" }, element("paragraph", {}, new Y.XmlText("card"))),
      /kanban/,
    ],
    [
      "an element deep in a list",
      () =>
        element(
          "bulletList",
          {},
          element(
            "listItem",
            {},
            element("paragraph", {}, new Y.XmlText("item")),
            element("kanban", {}),
          ),
        ),
      /kanban/,
    ],
    [
      "an attribute",
      () => element("heading", { level: 2, textAlign: "center" }, new Y.XmlText("Title")),
      /textAlign/,
    ],
    [
      "a mark",
      () => element("paragraph", {}, marked("noted", { comment: { id: "c1" } })),
      /comment/,
    ],
    [
      "a mark's attribute",
      () => element("paragraph", {}, marked("link", { link: { href: "https://a.co", rel: "me" } })),
      /rel/,
    ],
    [
      "blocks where the schema has one paragraph",
      () =>
        element(
          "table",
          {},
          element(
            "tableRow",
            {},
            element(
              "tableCell",
              {},
              element("paragraph", {}, new Y.XmlText("a")),
              element("paragraph", {}, new Y.XmlText("b")),
            ),
          ),
        ),
      /tableCell/,
    ],
    ["text outside any block", () => new Y.XmlText("loose"), /outside any block/],
  ];

  test("a page that reading it changes opens read-only, as the check says", () => {
    const app = markdown("before\n\nafter\n");
    const { initialDoc } = YBinding.prototype;
    const spy = spyOn(YBinding.prototype, "initialDoc").mockImplementation(function (
      this: YBinding,
      schema,
    ) {
      this.type.delete(1, 1);
      return initialDoc.call(this, schema);
    });
    try {
      const { host, opened, sent } = open(app, { user: { name: "Lars" } });
      const state = encodeBase64(Y.encodeStateAsUpdate(app));
      const reason = "reading the page changed it";
      expect(opened).toMatchObject({
        editable: false,
        reason,
        code: "changed-by-reading",
        yjs: [],
      });
      expect(JSON.parse(host.checkYjs(JSON.stringify({ state })))).toEqual({
        ok: false,
        reason,
        code: "changed-by-reading",
      });
      expect(sent).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  describe("content the schema has no place for", () => {
    test.each(UNSUPPORTED)(
      "%s opens read-only, and nothing is ever written",
      (_name, make, reason) => {
        const app = markdown("before\n\nafter\n");
        app.getXmlFragment("default").insert(1, [make()]);
        const before = content(app);
        const engine = open(app, { user: { name: "Lars" }, focused: true });
        const state = encodeBase64(Y.encodeStateAsUpdate(app));
        const check = JSON.parse(engine.host.checkYjs(JSON.stringify({ state }))) as YjsCheck;
        expect(check).toEqual({
          ok: false,
          reason: engine.opened.reason!,
          code: "does-not-fit",
        });
        expect(engine.opened.code).toBe("does-not-fit");
        expect(engine.opened.reason).toMatch(reason);
        expect(engine.opened.editable).toBe(false);
        // The rest of the page is there to read.
        expect(texts(engine)).toContain("before");
        expect(texts(engine)).toContain("after");
        caretIn(engine, "before", 6);
        expect(engine.view.type("x").handled).toBe(false);
        const random = randomizer(3);
        for (let step = 0; step < 200; step++) editView(engine.view, random);
        expect(texts(engine)).toContain("before");
        // The others go on editing, also inside what is left out here.
        const last = app.getXmlFragment("default").get(2) as Y.XmlElement;
        (last.get(0) as Y.XmlText).insert(0, "still ");
        expect(texts(engine)).toContain("still after");
        expect(engine.sent).toEqual([]);
        expect(engine.differences()).toBeNull();
        expect((before as unknown[]).length).toBe((content(app) as unknown[]).length);
        expect(() => engine.host.remote(engine.id, "x")).toThrow("read-only");
      },
    );

    test.each(UNSUPPORTED)(
      "%s that arrives while editing stays, and editing stops",
      (_name, make, reason) => {
        const app = markdown("before\n\nafter\n");
        const engine = open(app);
        caretIn(engine, "before", 6);
        engine.view.type("!");
        expect(engine.last.editable).toBe(true);
        const sent = engine.sent.length;
        app.getXmlFragment("default").insert(1, [make()]);
        const after = content(app);
        expect(engine.last.editable).toBe(false);
        expect(engine.last.reason).toMatch(reason);
        for (const key of ["Mod-z", "Backspace", "Mod-d"]) engine.view.send({ type: "key", key });
        engine.view.send({ type: "command", name: "undo" });
        expect(engine.sent).toHaveLength(sent);
        expect(content(app)).toEqual(after);
        expect(engine.differences()).toBeNull();
      },
    );

    // The caret has nowhere to go but where the page still is.
    test.each(UNSUPPORTED)(
      "%s that takes the place of the text the caret is in stops editing, and throws nothing",
      (_name, make, reason) => {
        for (const [text, at] of [
          ["before", 0],
          ["after", 1],
        ] as const)
          for (const whole of [true, false]) {
            const app = markdown("before\n\nafter\n");
            const engine = open(app, { focused: true, user: { name: "Lars" } });
            caretIn(engine, text, 5);
            const sent = engine.sent.length;
            const fragment = app.getXmlFragment("default");
            app.transact(() => {
              if (whole) fragment.delete(0, fragment.length);
              else fragment.delete(at, 1);
              fragment.insert(whole ? 0 : at, [make()]);
            });
            const after = content(app);
            expect(engine.last.editable).toBe(false);
            expect(engine.last.reason).toMatch(reason);
            // Nothing may be left to put a caret in.
            if (engine.view.selection) engine.view.type("x");
            expect(engine.sent.slice(sent)).toEqual([]);
            expect(content(app)).toEqual(after);
            expect(engine.differences()).toBeNull();
          }
      },
    );

    test("content that spoils the block the selection is in stops editing, and throws nothing", () => {
      const spoil: Record<string, (line: Y.XmlElement) => void> = {
        "a mark": (line) => (line.get(0) as Y.XmlText).format(0, 2, { zap: {} }),
        "a node in the text": (line) => (line.get(0) as Y.XmlText).insertEmbed(1, { a: 1 }),
        "a block in the line": (line) => line.insert(0, [new Y.XmlElement("paragraph")]),
        "a node in place of the text": (line) => {
          line.delete(0, line.length);
          line.insert(0, [new Y.XmlElement("zap")]);
        },
      };
      const pages = ["before\n", "after\n\nbefore\n", "- before\n- b\n", "after\n\n> - before\n"];
      const ranges = [
        [0, 0],
        [3, 3],
        [6, 6],
        [1, 5],
        [0, 6, "blocks"],
      ] as const;
      const lineIn = (type: Y.XmlFragment): Y.XmlElement | undefined => {
        for (const child of type.toArray()) {
          if (!(child instanceof Y.XmlElement)) continue;
          if (child.nodeName === "paragraph" && child.toString().includes("before")) return child;
          const found = lineIn(child);
          if (found) return found;
        }
        return undefined;
      };
      for (const [name, change] of Object.entries(spoil))
        for (const text of pages)
          for (const [from, to, blocks] of ranges) {
            const app = markdown(text);
            const engine = open(app, { focused: true, user: { name: "Lars" } });
            const block = engine.view.blocks.find((shown) => shown.text === "before")!.key;
            engine.view.send({
              type: "select",
              anchor: { block, offset: from },
              head: { block, offset: to },
              ...(blocks ? { blocks: true } : {}),
            });
            app.transact(() => change(lineIn(app.getXmlFragment("default"))!));
            const after = content(app);
            const where = `${name}, ${JSON.stringify(text)}, ${from} to ${to}`;
            expect(engine.last.editable, where).toBe(false);
            expect(engine.last.reason, where).toBeString();
            engine.view.type("x");
            expect(content(app), where).toEqual(after);
            expect(engine.differences(), where).toBeNull();
          }
    });

    test("an attribute the schema lacks, set on a block that was fine, stops editing too", () => {
      const app = markdown("before\n\nafter\n");
      const engine = open(app);
      caretIn(engine, "before", 0);
      (app.getXmlFragment("default").get(1) as Y.XmlElement).setAttribute("indent", "2");
      expect(engine.last.reason).toMatch(/indent/);
      expect(engine.last.yjs).toEqual([]);
    });

    test("what passes the check loses nothing when every block of it is written back", () => {
      for (const name of Object.keys(docs)) {
        const app = page(docs[name]!);
        const engine = open(app);
        expect(engine.opened.reason, name).toBeNull();
        const before = content(app) as unknown[];
        // Each block typed in and put back, which rewrites it from its node.
        for (const { key, kind } of [...engine.view.blocks]) {
          if (kind !== "text") continue;
          const at = { block: key, offset: 0 };
          engine.view.send({ type: "edit", from: at, to: at, text: "z", applied: false });
          engine.view.send({
            type: "edit",
            from: at,
            to: { ...at, offset: 1 },
            text: "",
            applied: false,
          });
        }
        const after = (content(app) as unknown[]).slice(0, before.length);
        expect(withoutEmptyTexts(after), name).toEqual(withoutEmptyTexts(before));
      }
    }, 60_000);

    test("a page opened to be read is not said to hold anything wrong", () => {
      const engine = open(markdown("one\n"), { editable: false });
      expect(engine.opened).toMatchObject({ editable: false, reason: null, code: null });
      caretIn(engine, "one", 1);
      expect(engine.view.type("x").handled).toBe(false);
      expect(engine.sent).toEqual([]);
      expect(JSON.parse(engine.host.copy(engine.id))).toMatchObject({ text: "" });
    });
  });

  describe("two people in the same line", () => {
    // Two engines on one page whose first line is empty, the first by client id first.
    const pairIn = (text: string, mine: string, theirs: string) => {
      const app = markdown(text);
      const line = app.getXmlFragment("default").get(0) as Y.XmlElement;
      line.delete(0, line.length);
      const both = [mine, theirs].map((typed) => {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(app));
        const engine = open(doc, { focused: true });
        const at = { block: engine.view.blocks[0]!.key, offset: 0 };
        engine.view.send({ type: "select", anchor: at, head: at });
        engine.view.type(typed);
        return engine;
      });
      return both as [Embedder, Embedder];
    };
    const taken = new Map<Embedder, number>();
    // What `from` sent since the last time.
    const pass = (from: Embedder, to: Embedder) => {
      const updates = from.sent.slice(taken.get(from) ?? 0);
      taken.set(from, from.sent.length);
      if (updates.length) to.receive(to.host.applyUpdates(to.id, JSON.stringify(updates)));
    };
    const settle = (a: Embedder, b: Embedder) => {
      for (let round = 0; round < 3; round++) {
        pass(a, b);
        pass(b, a);
      }
    };

    test("who both begin to type in it: each goes on in their own words, and nothing is there twice", () => {
      for (const [mine, theirs, next] of [
        ["hello ", "world ", "!"],
        ["👧", "か", "h"],
        ["a", "👩‍👩‍👧‍👦", "🇩🇰"],
      ] as const)
        for (const atOnce of [false, true]) {
          // Either may come first by client id.
          for (let time = 0; time < 6; time++) {
            const [a, b] = pairIn("x\n\nend\n", mine, theirs);
            if (atOnce) {
              const [own, other] = [[...a.sent], [...b.sent]];
              taken.set(a, own.length).set(b, other.length);
              a.receive(a.host.applyUpdates(a.id, JSON.stringify(other)));
              b.receive(b.host.applyUpdates(b.id, JSON.stringify(own)));
            } else settle(a, b);
            a.view.type(next);
            if (!atOnce) settle(a, b);
            b.view.type("z");
            b.view.type("y");
            settle(a, b);
            const wanted = [`${mine}${next}${theirs}zy`, `${theirs}zy${mine}${next}`];
            expect(wanted).toContain(texts(a)[0]!);
            expect(texts(b)[0]).toBe(texts(a)[0]!);
            // And back again, each their own.
            a.view.send({ type: "delete", direction: "backward", unit: "character" });
            b.view.send({ type: "delete", direction: "backward", unit: "character" });
            settle(a, b);
            expect([`${mine}${theirs}z`, `${theirs}z${mine}`]).toContain(texts(a)[0]!);
            expect(texts(b)[0]).toBe(texts(a)[0]!);
            expect(a.last.editable && b.last.editable).toBe(true);
          }
        }
    });

    test("and edit across both their words: bold, a word replaced over the seam, a split", () => {
      const [a, b] = pairIn("x\n\nend\n", "one", "two");
      settle(a, b);
      const { key } = a.view.blocks[0]!;
      const select = (from: number, to: number) =>
        a.view.send({
          type: "select",
          anchor: { block: key, offset: from },
          head: { block: key, offset: to },
        });
      select(1, 5);
      a.view.send({ type: "command", name: "bold" });
      settle(a, b);
      expect(b.view.blocks[0]!.runs).toEqual(a.view.blocks[0]!.runs);
      a.view.type("X", { block: key, offset: 2 }, { block: key, offset: 4 });
      b.view.type("+");
      settle(a, b);
      expect(texts(a)[0]).toHaveLength(6);
      expect(texts(b)).toEqual(texts(a));
      select(3, 3);
      a.view.send({ type: "split" });
      settle(a, b);
      expect(texts(b)).toEqual(texts(a));
      expect(texts(a).slice(0, 2).join("")).toHaveLength(6);
    });

    test("deep in a list: the words stay on screen when something else in the list changes", () => {
      const app = markdown("- a\n  - x\n- c\n");
      const lineAt = (...path: number[]) =>
        path.reduce<Y.XmlElement>(
          (at, index) => at.get(index) as Y.XmlElement,
          app.getXmlFragment("default") as unknown as Y.XmlElement,
        );
      const line = lineAt(0, 0, 1, 0, 0);
      line.delete(0, line.length);
      const engine = open(app, { focused: true });
      const at = { block: engine.view.blocks[1]!.key, offset: 0 };
      engine.view.send({ type: "select", anchor: at, head: at });
      engine.view.type("mine");
      line.insert(0, [new Y.XmlText("theirs ")]);
      expect(texts(engine)[1]).toBe("theirs mine");
      engine.view.type("!");
      expect(texts(engine)[1]).toBe("theirs mine!");
      (lineAt(0, 1, 0).get(0) as Y.XmlText).insert(0, "b");
      (lineAt(0, 0, 0).get(0) as Y.XmlText).insert(0, "b");
      expect(texts(engine).slice(0, 3)).toEqual(["ba", "theirs mine!", "bc"]);
      engine.view.send({ type: "delete", direction: "backward", unit: "line" });
      lineAt(0, 1).insert(1, [element("paragraph", {}, new Y.XmlText("new"))]);
      expect(texts(engine).slice(0, 4)).toEqual(["ba", "", "bc", "new"]);
      expect(line.toArray().join("")).toBe("");
      expect(engine.differences()).toBeNull();
    });

    test("one with the caret in an empty line stays before what the other writes there", () => {
      const app = markdown("x\n\nend\n");
      const line = app.getXmlFragment("default").get(0) as Y.XmlElement;
      line.delete(0, line.length);
      const engine = open(app, { focused: true });
      const at = { block: engine.view.blocks[0]!.key, offset: 0 };
      engine.view.send({ type: "select", anchor: at, head: at });
      line.insert(0, [new Y.XmlText("theirs")]);
      expect(engine.view.selection!.head.offset).toBe(0);
      engine.view.type("mine ");
      expect(texts(engine)[0]).toBe("mine theirs");
      expect(engine.differences()).toBeNull();
    });

    // Before a caret: it moves along. At it: it stays, and their text comes after it.
    test.each([
      ["ab", 2, 0, "X", 3, "Xab!"],
      ["abcd", 4, 0, "X", 5, "Xabcd!"],
      ["ab", 2, 0, "XYZ", 5, "XYZab!"],
      ["ab", 2, 1, "X", 3, "aXb!"],
      ["ab", 2, 2, "X", 2, "ab!X"],
      ["ab", 0, 0, "X", 0, "!Xab"],
      ["ab", 1, 1, "XYZ", 1, "a!XYZb"],
      ["ab", 1, 2, "X", 1, "a!bX"],
    ])(
      "in %j with the caret at %d, someone else's text put in at %d: %j",
      (text, caret, at, theirs, moved, then) => {
        const app = markdown(`${text}\n`);
        const engine = open(app, { focused: true });
        caretIn(engine, text, caret);
        const line = (app.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
        line.insert(at, theirs);
        expect(engine.view.selection!.head.offset).toBe(moved);
        engine.view.type("!");
        expect(texts(engine)[0]).toBe(then);
      },
    );

    // The same where both began in an empty line, so that whose comes first is up to Yjs.
    test.each([
      ["ab", "X"],
      ["abcd", "X"],
      ["ab", "XYZ"],
    ])(
      "having typed %j in an empty line when %j arrives, the next letter follows one's own",
      (mine, theirs) => {
        const seen = new Set<boolean>();
        for (let time = 0; time < 60 && seen.size < 2; time++) {
          const [a, b] = pairIn("x\n\nend\n", mine, theirs);
          pass(b, a);
          const isFirst = texts(a)[0]!.startsWith(mine);
          seen.add(isFirst);
          const { offset } = a.view.selection!.head;
          expect(offset).toBe(mine.length + (isFirst ? 0 : theirs.length));
          a.view.type("!");
          expect(texts(a)[0]).toBe(isFirst ? `${mine}!${theirs}` : `${theirs}${mine}!`);
        }
        expect(seen.size).toBe(2);
      },
    );

    // One line holds two texts, theirs and mine, and a change of mine to the page crosses what they type next.
    test.each([
      ["Return in a line below", 2, 3, (engine: Embedder) => engine.view.send({ type: "split" })],
      ["Return in the line above", 0, 5, (engine: Embedder) => engine.view.send({ type: "split" })],
      [
        "Return at the end of the line",
        1,
        -1,
        (engine: Embedder) => engine.view.send({ type: "split" }),
      ],
      ["Return at its start", 1, 0, (engine: Embedder) => engine.view.send({ type: "split" })],
      [
        "a line below deleted",
        2,
        0,
        (engine: Embedder) => {
          const at = (index: number, offset: number) => ({
            block: engine.view.blocks[index]!.key,
            offset,
          });
          engine.view.send({ type: "select", anchor: at(2, 0), head: at(3, 0) });
          engine.view.send({ type: "delete", direction: "backward", unit: "character" });
        },
      ],
      ["a list made of a line below", 2, 0, (engine: Embedder) => engine.view.type("- ")],
    ] as const)("%s: what the other types in it meanwhile is kept", (_what, line, offset, act) => {
      for (let time = 0; time < 6; time++) {
        const app = markdown("above\n\nx\n\none\n\ntwo\n");
        const empty = app.getXmlFragment("default").get(1) as Y.XmlElement;
        empty.delete(0, empty.length);
        const [a, b] = ["mine", "theirs"].map((typed) => {
          const doc = new Y.Doc();
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(app));
          const engine = open(doc, { focused: true });
          const at = { block: engine.view.blocks[1]!.key, offset: 0 };
          engine.view.send({ type: "select", anchor: at, head: at });
          engine.view.type(typed);
          return engine;
        }) as [Embedder, Embedder];
        settle(a, b);
        const block = a.view.blocks[line]!;
        const at = { block: block.key, offset: offset < 0 ? block.text.length : offset };
        a.view.send({ type: "select", anchor: at, head: at });
        act(a);
        b.view.type(" more");
        settle(a, b);
        expect(texts(a).join("|")).toContain("theirs more");
        expect(texts(a).join("|")).toContain("mine");
        expect(texts(b)).toEqual(texts(a));
      }
    });

    test("a caret stays in its line when someone types in it and another line says the same", () => {
      for (const [said, at, then] of [
        ["same", 2, "same!"],
        ["same", 0, "same!"],
        ["same", 4, "same!"],
        ["", 0, "!"],
      ] as const) {
        const app = markdown("a\n\nx\n\na\n\ny\n");
        const page = app.getXmlFragment("default");
        for (const index of [0, 2]) {
          const line = page.get(index) as Y.XmlElement;
          line.delete(0, line.length);
          if (said) line.insert(0, [new Y.XmlText(said)]);
        }
        const engine = open(app, { focused: true });
        const { key } = engine.view.blocks[0]!;
        const caret = { block: key, offset: at };
        engine.view.send({ type: "select", anchor: caret, head: caret });
        const line = page.get(0) as Y.XmlElement;
        if (said) (line.get(0) as Y.XmlText).insert(said.length, "!");
        else line.insert(0, [new Y.XmlText("!")]);
        expect(texts(engine)[0]).toBe(then);
        expect(engine.view.selection!.head).toEqual(caret);
      }
    });

    // A Yjs element keeps the name it was made with, so another kind of block, or one in a list, is a new element
    // with a copy of the text. What crosses the change goes into the old one, and is carried over.
    test.each([["# "], ["- "], ["> "]])(
      "%j typed at the start of a line: what someone else types in it at that moment is kept",
      (sign) => {
        const app = markdown("line\n\nend\n");
        const [a, b] = [0, 1].map(() => {
          const doc = new Y.Doc();
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(app));
          return open(doc, { focused: true });
        }) as [Embedder, Embedder];
        caretIn(a, "line", 0);
        caretIn(b, "line", 4);
        a.view.type(sign);
        b.view.type(" more");
        settle(a, b);
        expect(texts(a)[0]).toBe("line more");
      },
    );

    test("a line of two texts made bold keeps what its writers type meanwhile", () => {
      const app = markdown("line\n\nend\n");
      const line = app.getXmlFragment("default").get(0) as Y.XmlElement;
      line.delete(0, line.length);
      line.insert(0, [new Y.XmlText("mine"), new Y.XmlText("theirs")]);
      const [me, them] = [0, 1].map(() => {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(app));
        return open(doc, { focused: true });
      }) as [Embedder, Embedder];
      const bold = () => {
        const [first] = me.view.blocks;
        const at = (offset: number) => ({ block: first!.key, offset });
        me.view.send({ type: "select", anchor: at(0), head: at(first!.text.length) });
        me.view.send({ type: "command", name: "bold" });
      };
      bold();
      caretIn(them, "minetheirs", 7);
      them.view.type("X");
      settle(me, them);
      expect([texts(me)[0], texts(them)[0]]).toEqual(["minetheXirs", "minetheXirs"]);
      const marked = ({ view }: Embedder) => JSON.stringify(view.blocks[0]!.runs);
      expect(marked(me)).toContain("bold");
      expect(marked(them)).toBe(marked(me));
      bold();
      settle(me, them);
      expect(marked(them)).not.toContain("bold");
      expect(texts(them)[0]).toBe("minetheXirs");
    });

    test("undo and redo asked of a block are written once", () => {
      const app = markdown("one\n\ntwo\n\nthree\n");
      const engine = open(app, { focused: true });
      caretIn(engine, "two", 3);
      engine.view.send({ type: "key", key: "Enter" });
      const [first] = engine.view.blocks;
      const written = () => app.getXmlFragment("default").toArray();
      const split = written();
      expect(split).toHaveLength(4);
      for (const [name, blocks] of [
        ["undo", 3],
        ["redo", 4],
        ["undo", 3],
      ] as const) {
        engine.view.send({ type: "command", name, block: first!.key });
        settle(engine, engine);
        expect(written(), name).toHaveLength(blocks);
        expect(engine.view.blocks, name).toHaveLength(blocks);
      }
    });

    test("a caret goes with its line when someone moves that up, also from its very start", () => {
      for (const offset of [0, 2, 5]) {
        const app = markdown("top\n\n> one\n>\n> words\n\nend\n");
        const engine = open(app, { focused: true });
        caretIn(engine, "words", offset);
        // As y-prosemirror writes it: the two lines stay, and each has the other's text.
        const quote = app.getXmlFragment("default").get(1) as Y.XmlElement;
        app.transact(() => {
          for (const [index, text] of ["words", "one"].entries()) {
            const line = (quote.get(index) as Y.XmlElement).get(0) as Y.XmlText;
            line.delete(0, line.length);
            line.insert(0, text);
          }
        });
        expect(texts(engine).slice(0, 3)).toEqual(["top", "words", "one"]);
        const { head } = engine.view.selection!;
        expect(engine.view.blocks.find((block) => block.key === head.block)!.text).toBe("words");
        expect(head.offset).toBe(offset);
      }
    });

    test("letters that all arrived are all shown, in whatever order they came", () => {
      const app = markdown("-x\n\nend\n");
      const updates = stuckUpdates(app);
      const bare = new Y.Doc();
      Y.applyUpdate(bare, Y.encodeStateAsUpdate(app));
      for (const update of updates) Y.applyUpdate(bare, update);
      // When this fails Yjs has mended it, and `takeWaiting` can go.
      expect(bare.store.pendingStructs).not.toBeNull();
      const whole = new Y.Doc();
      Y.applyUpdate(whole, Y.mergeUpdates([Y.encodeStateAsUpdate(app), ...updates]));
      const line = whole.getXmlFragment("default").get(0) as Y.XmlElement;
      const wanted = (line.get(0) as Y.XmlText).toString();

      const engine = open(app);
      for (const update of updates)
        engine.receive(engine.host.applyUpdate(engine.id, encodeBase64(update)));
      expect(engine.last.gap).toBe(false);
      expect(texts(engine)[0]).toBe(wanted);
      const later = open(app, { updates: updates.map(encodeBase64) });
      expect(later.opened.gap).toBe(false);
      expect(texts(later)[0]).toBe(wanted);
    });

    test("a caret stays before what someone else writes at it, and after what they write before it", () => {
      const app = markdown("ab\n");
      const engine = open(app, { focused: true });
      const line = (app.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
      caretIn(engine, "ab", 1);
      line.insert(1, "XY");
      expect(engine.view.selection!.head.offset).toBe(1);
      line.insert(0, "Z");
      expect(engine.view.selection!.head.offset).toBe(2);
      engine.view.type("!");
      expect(texts(engine)[0]).toBe("Za!XYb");
    });
  });

  describe("no place is inside a character", () => {
    const CLUSTERS = [
      "a",
      "👧",
      "👋🏽",
      "🇩🇰",
      "👩‍👩‍👧‍👦",
      "❤️",
      "1️⃣",
      "e\u0301",
      "한",
      "\u1112\u1161\u11ab",
      "नि",
      "か\u3099",
      "🏴\u{E0067}\u{E0062}\u{E007F}",
    ];
    // What someone else may leave beside a character that makes the two one.
    const PARTS = [
      "\u0301",
      "🏽",
      "\u200D👧",
      "\uFE0F",
      "🇩",
      "🇰",
      "\u1161",
      "\u11ab",
      "\u3099",
      "b",
    ];
    const segments = new Intl.Segmenter("en", { granularity: "grapheme" });
    const edges = (text: string) => {
      const found = new Set([text.length]);
      for (const { index } of segments.segment(text)) found.add(index);
      return found;
    };

    test("carets, both ends of a selection, and what is drawn over the text, whatever someone else writes", () => {
      const random = randomizer(77);
      const pick = <T>(list: readonly T[]) => list[random(list.length)]!;
      for (let round = 0; round < 400; round++) {
        const word = () => Array.from({ length: 1 + random(4) }, () => pick(CLUSTERS)).join("");
        const app = markdown("x\n\nend\n");
        const line = (app.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
        line.insert(0, word());
        line.delete(line.length - 1, 1);
        const engine = open(app, { focused: true, user: { name: "Lars" } });
        const block = engine.view.blocks[0]!.key;
        const place = () => ({ block, offset: pick([...edges(texts(engine)[0]!)]) });
        engine.view.send({ type: "select", anchor: place(), head: random(2) ? place() : place() });
        const quote = { from: place(), to: place() };
        if (quote.from.offset < quote.to.offset)
          engine.host.decorate(
            engine.id,
            "threads",
            JSON.stringify([{ id: "t", type: "comment", anchor: quote.from, head: quote.to }]),
          );
        for (let step = 0; step < 4; step++) {
          const text = line.toString();
          const at = pick([...edges(text)]);
          if (random(3)) line.insert(at, pick(PARTS));
          else {
            const end = pick([...edges(text)]);
            line.delete(Math.min(at, end), Math.abs(end - at));
          }
          const shown = engine.view.blocks[0]!;
          const allowed = edges(shown.text);
          const { anchor, head } = engine.view.selection!;
          const where = JSON.stringify([shown.text, anchor.offset, head.offset]);
          if (anchor.block === block) expect(allowed.has(anchor.offset), where).toBe(true);
          if (head.block === block) expect(allowed.has(head.offset), where).toBe(true);
          for (const { from, to } of shown.decorations ?? [])
            expect(allowed.has(from) && allowed.has(to), `${where} ${from}-${to}`).toBe(true);
        }
      }
    }, 60_000);
  });

  describe("an input method on a shared page", () => {
    const line = (app: Y.Doc, index: number) =>
      (app.getXmlFragment("default").get(index) as Y.XmlElement).get(0) as Y.XmlText;
    // "かん" composed in "two| here", and what the input method makes of it after `change`.
    const during = (change: (app: Y.Doc) => void) => {
      const app = markdown("one\n\ntwo here\n");
      const engine = open(app, { focused: true });
      caretIn(engine, "two here", 3);
      const { block } = engine.view.selection!.head;
      const at = { block, offset: 3 };
      engine.view.type("かん", at, at, true);
      app.transact(() => change(app));
      return { app, engine, block };
    };
    const showing = (engine: Embedder) => (engine.last as unknown as Update).composing;
    const ELSEWHERE: [name: string, change: (app: Y.Doc) => void, wanted: string][] = [
      ["in another block", (app) => line(app, 0).insert(0, "X"), "two感 here"],
      ["at the line's start", (app) => line(app, 1).insert(0, "X"), "Xtwo感 here"],
      ["at the line's end", (app) => line(app, 1).insert(10, "X"), "two感 hereX"],
      ["right before it", (app) => line(app, 1).insert(3, "X"), "twoX感 here"],
      ["right after it", (app) => line(app, 1).insert(5, "X"), "two感X here"],
      ["by a word made bold", (app) => line(app, 1).format(0, 2, { bold: {} }), "two感 here"],
      [
        "by words deleted around it",
        (app) => (line(app, 1).delete(6, 4), line(app, 1).delete(0, 2)),
        "o感 ",
      ],
      [
        "in the line and in the one above at once",
        (app) => (line(app, 0).insert(0, "X"), line(app, 1).insert(0, "X")),
        "Xtwo感 here",
      ],
    ];

    test.each(ELSEWHERE)("goes on when someone else writes %s", (_name, change, wanted) => {
      const { engine, block } = during(change);
      const range = showing(engine);
      expect(range).not.toBeNull();
      const shown = engine.view.block(block).text;
      expect(shown.slice(range!.from, range!.to)).toBe("かん");
      const [from, to] = [range!.from, range!.to].map((offset) => ({ block, offset }));
      engine.view.type("感", from!, to!, true);
      engine.view.send({ type: "compositionEnd" });
      expect(engine.view.block(block).text).toBe(wanted);
      expect(engine.differences()).toBeNull();
    });

    test("is over when its line goes, and nothing of it comes back", () => {
      const { app, engine } = during((doc) => doc.getXmlFragment("default").delete(1, 1));
      expect(showing(engine)).toBeNull();
      expect(texts(engine)[0]).toBe("one");
      expect(JSON.stringify(content(app))).not.toContain("かん");
      expect(engine.differences()).toBeNull();
    });

    test("is over when the page can only be read, keeps what it showed, and starts anew after", () => {
      const { app, engine, block } = during((doc) =>
        doc.getXmlFragment("default").push([element("kanban", {})]),
      );
      expect(engine.last).toMatchObject({ editable: false });
      const page = content(app);
      const range = showing(engine) ?? { from: 3, to: 5 };
      const [from, to] = [range.from, range.to].map((offset) => ({ block, offset }));
      expect(engine.view.type("感", from!, to!, true).handled).toBe(false);
      engine.view.send({ type: "compositionEnd" });
      expect(content(app)).toEqual(page);
      expect(engine.view.block(block).text).toBe("twoかん here");

      const fragment = app.getXmlFragment("default");
      fragment.delete(fragment.length - 1, 1);
      expect(engine.last).toMatchObject({ editable: true });
      const at = { block, offset: 5 };
      engine.view.send({ type: "select", anchor: at, head: at });
      engine.view.type("字", at, at, true);
      engine.view.send({ type: "compositionEnd" });
      expect(engine.view.block(block).text).toBe("twoかん字 here");
      expect(engine.differences()).toBeNull();
    });

    test("a word is corrected where it is after someone else wrote before it", () => {
      const app = markdown("a teh b\n");
      const engine = open(app, { focused: true });
      caretIn(engine, "a teh b", 5);
      const { block } = engine.view.selection!.head;
      line(app, 0).insert(0, "new ");
      const caret = { block, offset: 9 };
      engine.view.type("the", { block, offset: 6 }, caret, false, { anchor: caret, head: caret });
      engine.view.type(" ");
      expect(engine.view.block(block).text).toBe("new a the  b");
      expect(engine.differences()).toBeNull();
    });
  });

  describe("attributes", () => {
    // A document around one node of the type, as deep as the schema has it.
    const around = (node: PMNode): PMNode | null => {
      const top = schema.topNodeType;
      const line = top.contentMatch.defaultType!;
      const wrappers = node.isInline ? [line] : top.contentMatch.findWrapping(node.type);
      const inner = wrappers?.reduceRight<PMNode | null>(
        (held, type) => held && type.createAndFill(null, held),
        node,
      );
      return inner ? top.createAndFill(null, inner) : null;
    };
    const VALUES = [
      null,
      undefined,
      "",
      "1",
      0,
      1,
      2.5,
      -1,
      true,
      false,
      {},
      { a: null },
      [],
      [80],
    ];
    const written = (doc: PMNode) => {
      const app = markdown("one\n");
      const engine = open(app);
      const size = parse("one\n").doc.content.size;
      const now = JSON.parse(engine.host.document(engine.id)) as object;
      const end = schema.nodeFromJSON(now).content.size;
      expect(end).toBeGreaterThanOrEqual(size);
      const step = {
        stepType: "replace",
        from: 0,
        to: end,
        slice: { content: doc.toJSON().content },
      };
      engine.receive(engine.host.transact(engine.id, JSON.stringify([step])));
      return { app, engine };
    };
    const held = (engine: Embedder) => JSON.parse(engine.host.document(engine.id)) as unknown;

    test("whoever writes one, whatever its value, holds what everyone else reads", () => {
      const wrong: string[] = [];
      const look = (what: string, doc: PMNode | null) => {
        expect(doc, what).not.toBeNull();
        const { app, engine } = written(doc!);
        const mine = JSON.stringify(held(engine));
        const reader = JSON.stringify(held(open(app)));
        const web = JSON.stringify(
          yXmlFragmentToProseMirrorRootNode(app.getXmlFragment("default"), schema).toJSON(),
        );
        if (mine !== reader || mine !== web) wrong.push(what);
      };
      for (const type of Object.values(schema.nodes))
        for (const name in type.spec.attrs)
          for (const value of VALUES)
            look(
              `${type.name}.${name}: ${JSON.stringify(value)}`,
              around(type.createAndFill({ [name]: value })!),
            );
      const line = schema.topNodeType.contentMatch.defaultType!;
      for (const type of Object.values(schema.marks))
        for (const name in type.spec.attrs)
          for (const value of VALUES)
            look(
              `${type.name}.${name}: ${JSON.stringify(value)}`,
              around(line.create(null, schema.text("x", [type.create({ [name]: value })]))),
            );
      expect(wrong).toEqual([]);
    }, 60_000);
  });

  describe("a page that does not fit the schema for a while", () => {
    const copy = (app: Y.Doc) => {
      const made = new Y.Doc();
      Y.applyUpdate(made, Y.encodeStateAsUpdate(app));
      return made;
    };
    const receive = (engine: Embedder, updates: readonly string[]) => {
      const answer = engine.host.applyUpdates(engine.id, JSON.stringify(updates));
      engine.receive(answer);
    };
    const quoteIn = (app: Y.Doc) =>
      app
        .getXmlFragment("default")
        .toArray()
        .find((child) => (child as Y.XmlElement).nodeName === "blockquote") as Y.XmlElement;
    test("two people type in a quote's empty line, one turns it into a list, and the list comes first", () => {
      const app = markdown("> q\n\nend\n");
      const line = quoteIn(app).get(0) as Y.XmlElement;
      line.delete(0, line.length);
      const reader = open(copy(app));
      const both = [open(copy(app)), open(copy(app))].map((engine) => {
        caretIn(engine, "", 0);
        engine.view.type("a");
        return engine;
      });
      const [typist, turner] = byClient(both);
      receive(turner!, typist!.sent);
      turner!.view.send({ type: "key", key: "Mod-Shift-8" });
      const mine = reader.sent.length;

      receive(reader, turner!.sent);
      // The line is in the turner's own words by then: the page fits, and nobody has to wait.
      expect(reader.last).toMatchObject({ gap: true, editable: true, reason: null });

      receive(reader, typist!.sent);
      expect(reader.last).toMatchObject({ gap: false, editable: true, reason: null });
      expect(texts(reader)).toEqual(texts(turner!));
      expect(texts(reader)[0]).toBe("aa");
      caretIn(reader, "end", 3);
      reader.view.type("!");
      expect(reader.sent.length).toBeGreaterThan(mine);
      for (const each of [typist!, turner!]) receive(each, [...turner!.sent, ...reader.sent]);
      const pages = [typist!, turner!, reader].map((each) => {
        const held = new Y.Doc();
        Y.applyUpdate(held, decodeBase64(each.host.state(each.id)));
        return content(held);
      });
      expect(pages[0]).toEqual(pages[2]);
      expect(pages[1]).toEqual(pages[2]);
      expect(JSON.stringify(pages[2])).toContain("end!");
    });

    test.each(UNSUPPORTED)(
      "%s stops editing until it is gone, and no longer",
      (_name, make, reason) => {
        const app = markdown("before\n\nafter\n");
        const engine = open(app);
        caretIn(engine, "before", 6);
        engine.view.type("!");
        const fragment = app.getXmlFragment("default");
        fragment.insert(1, [make()]);
        expect(engine.last).toMatchObject({ editable: false, gap: false });
        expect(engine.last.reason).toMatch(reason);
        // Whatever else changes, it stays so while the content is there, and is not taken away.
        const sent = engine.sent.length;
        ((fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, "still ");
        fragment.push([element("paragraph", {}, new Y.XmlText("more"))]);
        const held = content(app);
        engine.view.type("x");
        engine.view.send({ type: "command", name: "undo" });
        expect(engine.last.editable).toBe(false);
        expect(engine.last.reason).toMatch(reason);
        expect(engine.sent).toHaveLength(sent);
        expect(content(app)).toEqual(held);

        fragment.delete(1, 1);
        expect(engine.last).toMatchObject({ editable: true, reason: null });
        expect(texts(engine).filter(Boolean)).toEqual(["still before!", "after", "more"]);
        caretIn(engine, "after", 5);
        engine.view.type("?");
        expect(engine.sent.length).toBeGreaterThan(sent);
        expect(JSON.stringify(content(app))).toContain("after?");
        expect(engine.differences()).toBeNull();
      },
    );

    test("one opened that way can be edited once it fits, and one opened to be read cannot", () => {
      for (const editable of [true, false]) {
        const app = markdown("| a |\n| --- |\n\nend\n");
        const table = app.getXmlFragment("default").get(0) as Y.XmlElement;
        const [row] = table.toArray() as Y.XmlElement[];
        const again = row!.clone();
        table.delete(0, 1);
        const engine = open(app, { editable });
        expect(engine.opened.editable).toBe(false);
        expect(engine.opened.reason).toMatch(/table/);
        table.insert(0, [again]);
        expect(engine.last).toMatchObject({ editable, reason: null });
        expect(texts(engine).filter(Boolean)).toEqual(["a", "end"]);
        expect(engine.differences()).toBeNull();
      }
    });

    test("one opened with updates missing is not judged until they are here, and then it is", () => {
      const app = markdown("| a |\n| --- |\n\nend\n");
      const other = copy(app);
      const updates: string[] = [];
      other.on("update", (update: Uint8Array) => updates.push(encodeBase64(update)));
      const table = other.getXmlFragment("default").get(0) as Y.XmlElement;
      const cell = (table.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
      ((cell.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(1, "s");
      table.delete(0, 1);
      const config = {
        state: encodeBase64(Y.encodeStateAsUpdate(app)),
        updates: [updates[1]!],
      };
      const engine = open(app, config);
      expect(engine.opened).toMatchObject({ gap: true, editable: false, reason: null });
      const check = JSON.parse(engine.host.checkYjs(JSON.stringify(config))) as YjsCheck;
      expect(check.ok).toBe(false);
      receive(engine, [updates[0]!]);
      expect(engine.last).toMatchObject({ gap: false, editable: false });
      expect(engine.last.reason).toMatch(/table/);
      expect(engine.sent).toEqual([]);
    });

    test("a missing update leaves a page that fits as it is", () => {
      const app = markdown("one\n\ntwo\n");
      const engine = open(app);
      const other = copy(app);
      const updates: string[] = [];
      other.on("update", (update: Uint8Array) => updates.push(encodeBase64(update)));
      const text = (other.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
      text.insert(3, "a");
      text.insert(4, "b");
      receive(engine, [updates[1]!]);
      expect(engine.last).toMatchObject({ gap: true, editable: true, reason: null });
      caretIn(engine, "two", 3);
      expect(engine.view.type("!").handled).toBe(true);
    });

    test("an undo that leaves the page unfit goes out only once it fits again", () => {
      const app = markdown("| a |\n| --- |\n\nend\n");
      const engine = open(app);
      caretIn(engine, "a", 1);
      engine.view.send({ type: "key", key: "Tab" });
      const table = app.getXmlFragment("default").get(0) as Y.XmlElement;
      expect(table).toHaveLength(2);
      const again = (table.get(0) as Y.XmlElement).clone();
      // The row that was there goes, and undo takes the new one.
      table.delete(0, 1);
      const sent = engine.sent.length;
      engine.view.send({ type: "command", name: "undo" });
      expect(engine.last).toMatchObject({ editable: false, code: "does-not-fit" });
      expect(engine.sent).toHaveLength(sent);
      expect(table).toHaveLength(1);

      table.push([again]);
      expect(engine.last).toMatchObject({ editable: true, reason: null, code: null });
      expect(engine.sent.length).toBeGreaterThan(sent);
      expect(table).toHaveLength(1);
      expect(engine.differences()).toBeNull();
    });

    describe("a container two edits emptied", () => {
      const emptied = () => {
        const app = markdown("before\n\n> quote\n\nend\n");
        quoteIn(app).delete(0, 1);
        return app;
      };

      test("has an empty line to type in, which is nobody's until someone does", () => {
        const app = markdown("before\n\n> quote\n\nend\n");
        const engine = open(app, { focused: true, user: { name: "Lars" } });
        caretIn(engine, "quote", 5);
        quoteIn(app).delete(0, 1);
        expect(engine.last).toMatchObject({ editable: true, reason: null });
        expect(texts(engine).slice(0, 3)).toEqual(["before", "", "end"]);
        expect(texts(open(app)).slice(0, 3)).toEqual(["before", "", "end"]);
        // Typing elsewhere, and the caret in it, write nothing into it.
        caretIn(engine, "before", 6);
        engine.view.type("!");
        const { key } = engine.view.blocks[1]!;
        const at = { block: key, offset: 0 };
        engine.view.send({ type: "select", anchor: at, head: at });
        expect(quoteIn(app)).toHaveLength(0);
        expect(engine.view.selection!.head).toEqual(at);
        const first = app.getXmlFragment("default").get(0) as Y.XmlElement;
        (first.get(0) as Y.XmlText).insert(0, "just ");
        expect(engine.view.selection!.head).toEqual(at);

        engine.view.type("new");
        expect(texts(engine).slice(0, 3)).toEqual(["just before!", "new", "end"]);
        expect(quoteIn(app).toString()).toContain("new");
        expect(engine.differences()).toBeNull();
        engine.view.send({ type: "command", name: "undo" });
        expect(engine.last.editable).toBe(true);
        expect(engine.differences()).toBeNull();
      });

      test("shows its line once an update that was missing elsewhere has come", () => {
        for (const source of ["> quote\n", "- quote\n", "> - quote\n", "- one\n  - two\n"]) {
          const app = markdown(`before\n\n${source}\nend\n`);
          const mine = copy(app);
          const engine = open(mine);
          const updates: Uint8Array[] = [];
          app.on("update", (update: Uint8Array) => updates.push(update));
          const first = (app.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
          first.insert(6, "!");
          first.insert(7, "?");
          const holder = app.getXmlFragment("default").get(1) as Y.XmlElement;
          const item = holder.get(0) as Y.XmlElement;
          const inner = { "> -": item, "- o": item.get(1) as Y.XmlElement }[source.slice(0, 3)];
          (inner ?? holder).delete(0, 1);
          // The first letter comes last.
          const [letter, ...rest] = updates;
          for (const update of rest)
            engine.receive(engine.host.applyUpdate(engine.id, encodeBase64(update)));
          expect(engine.last.gap).toBe(true);
          engine.receive(engine.host.applyUpdate(engine.id, encodeBase64(letter!)));
          expect(engine.last.gap).toBe(false);
          expect(engine.last.editable).toBe(true);
          expect(texts(engine)).toEqual(texts(open(copy(app))));
        }
      });

      test("keeps the words of two people who type in it at once", () => {
        const app = emptied();
        const both = [open(copy(app)), open(copy(app))];
        for (const [index, engine] of both.entries()) {
          const at = { block: engine.view.blocks[1]!.key, offset: 0 };
          engine.view.send({ type: "select", anchor: at, head: at });
          engine.view.type(`words${index}`);
        }
        const [a, b] = both.map(({ sent }) => [...sent]);
        receive(both[0]!, b!);
        receive(both[1]!, a!);
        expect(both.map((each) => each.last.editable)).toEqual([true, true]);
        expect(texts(both[0]!)).toEqual(texts(both[1]!));
        for (const word of ["words0", "words1"]) expect(texts(both[0]!)).toContain(word);
      });

      test("is waited for while updates are missing", () => {
        const app = markdown("> quote\n\nend\n");
        const engine = open(app);
        const other = copy(app);
        const updates: string[] = [];
        other.on("update", (update: Uint8Array) => updates.push(encodeBase64(update)));
        const line = quoteIn(other).get(0) as Y.XmlElement;
        (line.get(0) as Y.XmlText).insert(5, "s");
        quoteIn(other).delete(0, 1);
        receive(engine, [updates[1]!]);
        expect(engine.last).toMatchObject({
          editable: false,
          reason: null,
          code: "updates-missing",
        });
        receive(engine, [updates[0]!]);
        expect(engine.last).toMatchObject({ editable: true, reason: null, code: null });
        expect(texts(engine)[0]).toBe("");
      });
    });
  });

  test("base64 both ways, for every length of the last group", () => {
    for (let length = 0; length < 70; length++) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 97 + length) & 255);
      const text = Buffer.from(bytes).toString("base64");
      expect(encodeBase64(bytes)).toBe(text);
      expect([...decodeBase64(text)]).toEqual([...bytes]);
    }
  });

  test("the decoder reads UTF-8 of any length as TextDecoder does, and refuses what is not", () => {
    for (const text of [
      "",
      "plain",
      "caf\u00E9 \u{1F600}",
      "\uFEFFx",
      "\u00E9".repeat(20_000),
      "a".repeat(70_000),
    ])
      expect(decodeUtf8(new TextEncoder().encode(text))).toBe(text);
    expect(() => decodeUtf8(Uint8Array.of(0x61, 0xc3))).toThrow();
  });

  test("a page opens from the updates it was stored as, with or without a state to start from", () => {
    const app = markdown("one\n\ntwo\n");
    const state = encodeBase64(Y.encodeStateAsUpdateV2(app));
    const first = encodeBase64(Y.encodeStateAsUpdate(app));
    const later: string[] = [];
    app.on("update", (update: Uint8Array) => later.push(encodeBase64(update)));
    const text = (app.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
    for (const char of "abc") text.insert(0, char);
    const host = createCollabHost({ schema, preset: grid });
    const shown = (config: YjsConfig) => {
      const opened = JSON.parse(host.openYjs(JSON.stringify(config))) as Update["reset"] & {
        blocks: { text: string }[];
      } & YjsOutput;
      return [opened.blocks.map((block) => block.text).join("|"), opened.gap, opened.yjs.length];
    };
    expect(shown({ state, version: 2, updates: later })).toEqual(["cbaone|two", false, 0]);
    expect(shown({ updates: [first, ...later] })).toEqual(["cbaone|two", false, 0]);
    // One that was lost is said, as it is while the page is open.
    expect(shown({ updates: [first, later[0]!, later[2]!] })).toEqual(["aone|two", true, 0]);
  });

  test("a shared page opens with its first blocks, takes a change from someone else, and finds", () => {
    const app = markdown(Array.from({ length: 80 }, (_, index) => `line ${index}`).join("\n\n"));
    const host = createCollabHost({ schema, preset: grid });
    const state = encodeBase64(Y.encodeStateAsUpdate(app));
    const open = () =>
      JSON.parse(host.openYjs(JSON.stringify({ state, first: 10 }))) as {
        id: number;
        more?: true;
        blocks: { text: string }[];
      };
    const opened = open();
    expect(opened.blocks).toHaveLength(10);
    expect(opened.more).toBe(true);
    type Answer = Update & YjsOutput;
    const next = JSON.parse(host.more(opened.id, 30)) as Answer;
    expect(next.patches).toMatchObject([{ type: "splice", remove: [] }]);
    expect(next).toMatchObject({ more: true, yjs: [] });
    expect((JSON.parse(host.more(opened.id)) as Answer).more).toBeUndefined();
    const found = JSON.parse(host.find(opened.id, JSON.stringify({ query: "LINE 7" }))) as Answer;
    // "line 7" and "line 70" to "line 79".
    expect(found.find).toMatchObject({ count: 11, current: 0 });
    expect(found.yjs).toEqual([]);

    const other = open();
    const before = Y.encodeStateVector(app);
    const text = (app.getXmlFragment("default").get(60) as Y.XmlElement).get(0) as Y.XmlText;
    text.insert(0, "new ");
    const update = encodeBase64(Y.encodeStateAsUpdate(app, before));
    const answer = JSON.parse(host.applyUpdate(other.id, update)) as Answer;
    const inserted = answer.patches.flatMap((patch) =>
      patch.type === "splice" ? patch.insert : [],
    );
    expect(inserted).toHaveLength(70);
    expect(inserted[50]!.text).toBe("new line 60");
  });
}

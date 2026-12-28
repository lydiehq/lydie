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
      // Nobody can say yet whether the page fits: no verdict, and nothing can be written over.
      expect(reader.last).toMatchObject({ gap: true, editable: false, reason: null });
      caretIn(reader, "end", 3);
      expect(reader.view.type("x").handled).toBe(false);
      expect(reader.sent).toHaveLength(mine);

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

import { afterEach, expect, test } from "bun:test";

import type { Preset } from "@lydie/plume";
import { expectInStep, ReferenceView } from "@lydie/plume/testing";
import {
  absolutePositionToRelativePosition,
  createDecorations,
  prosemirrorToYXmlFragment,
  ySyncPluginKey,
  yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import type { Node as PMNode } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import { canSplit } from "prosemirror-transform";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";

import { collaborate } from "../src/index";
import type { Setup } from "./setup";
import { HeadlessEditor } from "./tiptap";

// The binding's tests on one schema and preset: Plume's own (`src/binding.test.ts`), and an app's.
export function bindingSuite({ schema, preset, grid, parse, docs, edited }: Setup) {
  const config = { ...preset, schema, mac: true };
  const NETWORK = Symbol("network");

  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  // The phone (a Plume session through this binding) and the web (y-tiptap's own plugins) on two
  // Y.Docs, with updates held until `deliver`.
  function pair(
    doc: PMNode,
    { live = false, using = preset }: { live?: boolean; using?: Preset } = {},
  ) {
    const phoneDoc = new Y.Doc();
    const webDoc = new Y.Doc();
    prosemirrorToYXmlFragment(doc, webDoc.getXmlFragment("default"));
    Y.applyUpdate(phoneDoc, Y.encodeStateAsUpdate(webDoc));
    const toWeb: Uint8Array[] = [];
    const toPhone: Uint8Array[] = [];
    const deliver = () => {
      while (toWeb.length || toPhone.length) {
        if (toWeb.length) Y.applyUpdate(webDoc, Y.mergeUpdates(toWeb.splice(0)), NETWORK);
        if (toPhone.length) Y.applyUpdate(phoneDoc, Y.mergeUpdates(toPhone.splice(0)), NETWORK);
      }
    };
    phoneDoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === NETWORK) return;
      toWeb.push(update);
      if (live) deliver();
    });
    webDoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === NETWORK) return;
      toPhone.push(update);
      if (live) deliver();
    });
    const phoneAwareness = new Awareness(phoneDoc);
    const webAwareness = new Awareness(webDoc);
    const { session, binding } = collaborate(
      { ...using, schema, mac: true },
      phoneDoc.getXmlFragment("default"),
      {
        awareness: phoneAwareness,
        user: { name: "Phone", color: "#336699" },
        carets: true,
      },
    );
    const view = new ReferenceView(session);
    const web = new HeadlessEditor(schema, webDoc.getXmlFragment("default"));
    cleanups.push(() => {
      view.destroy();
      binding.destroy();
      web.destroy();
      phoneAwareness.destroy();
      webAwareness.destroy();
    });
    const syncAwareness = () => {
      applyAwarenessUpdate(
        webAwareness,
        encodeAwarenessUpdate(phoneAwareness, [phoneDoc.clientID]),
        NETWORK,
      );
      applyAwarenessUpdate(
        phoneAwareness,
        encodeAwarenessUpdate(webAwareness, [webDoc.clientID]),
        NETWORK,
      );
    };
    return {
      session,
      binding,
      view,
      web,
      phoneDoc,
      webDoc,
      webAwareness,
      deliver,
      syncAwareness,
    };
  }

  // The Yjs layout as data: element names, attributes and children, and text as formatted runs.
  function structure(type: Y.XmlFragment | Y.XmlElement | Y.XmlText | Y.XmlHook): unknown {
    // An inline object in text is a Yjs element in the delta: its structure, not its internals.
    if (type instanceof Y.XmlText) {
      return (type.toDelta() as { insert: unknown }[]).map((op) =>
        op.insert instanceof Y.AbstractType
          ? { ...op, insert: structure(op.insert as Y.XmlElement) }
          : op,
      );
    }
    if (type instanceof Y.XmlElement) {
      return {
        name: type.nodeName,
        attrs: type.getAttributes(),
        children: type.toArray().map(structure),
      };
    }
    if (type instanceof Y.XmlFragment) return type.toArray().map(structure);
    return null;
  }

  // Positions inside the text of each textblock, in document order.
  function textblocks(doc: PMNode) {
    const found: { from: number; to: number }[] = [];
    doc.descendants((node, pos) => {
      if (node.isTextblock) found.push({ from: pos + 1, to: pos + 1 + node.content.size });
    });
    return found;
  }

  // The rooms `duplicate-then-type` and `duplicate-then-the-other-types` of packages/plume-rs.
  test("a block that is in the page twice as one node: words typed in either are in that one for everyone", () => {
    for (const index of [0, 1])
      for (const who of ["phone", "web"] as const) {
        const { session, web, deliver } = pair(parse("same\n\nend\n").doc);
        const [node] = session.state.doc.content.content;
        session.transact(session.state.tr.insert(node!.nodeSize, node!));
        expect(session.state.doc.child(0)).toBe(session.state.doc.child(1));
        deliver();
        const end = (index + 1) * node!.nodeSize - 1;
        if (who === "phone") session.transact(session.state.tr.insertText("!", end));
        else web.dispatch(web.state.tr.insertText("!", end));
        deliver();
        const wanted = ["same", "same", "end"].map((text, at) => (at === index ? "same!" : text));
        for (const { doc } of [session.state, web.state]) {
          const shown = doc.content.content.map((block) => block.textContent);
          expect(shown.slice(0, 3), `${who} in ${index}`).toEqual(wanted);
        }
      }
  });

  test("a document written through the binding has the web editor's Yjs layout and reads back", () => {
    // Without the preset's plugins: the trailing paragraph would be written too.
    const config = { ...preset, schema, mac: true, plugins: [] };
    for (const [name, doc] of Object.entries(docs)) {
      const web = new Y.Doc();
      prosemirrorToYXmlFragment(doc, web.getXmlFragment("default"));
      const phone = new Y.Doc();
      const { session, binding } = collaborate(config, phone.getXmlFragment("default"));
      session.transact(
        session.state.tr.replaceWith(0, session.state.doc.content.size, doc.content),
      );
      binding.destroy();

      const written = phone.getXmlFragment("default");
      expect(structure(written), name).toEqual(structure(web.getXmlFragment("default")));
      expect(yXmlFragmentToProseMirrorRootNode(written, schema).eq(doc), name).toBe(true);
      const reader = collaborate(config, web.getXmlFragment("default"));
      expect(reader.session.state.doc.eq(doc), name).toBe(true);
      reader.binding.destroy();
    }
  }, 30_000);

  test("a Plume session and the web editor editing at once converge", () => {
    const typed = ["a", " ", "-", "x", "1", "é", "😀"];
    const commands = ["bold", "bulletList", "blockquote", "indent", "outdent", "undo", "redo"];
    for (const [index, source] of edited.entries()) {
      const { session, view, web, phoneDoc, webDoc, deliver } = pair(docs[source]!);
      let seed = 99 + index;
      const random = (below: number) => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed % below;
      };
      // A native view never puts the caret inside a surrogate pair. A lone surrogate does not
      // survive Yjs's UTF-8 updates (it arrives as U+FFFD), so the documents would differ.
      const point = () => {
        const block = view.blocks[random(view.blocks.length)]!;
        let offset = random(block.text.length + 1);
        if (/[\udc00-\udfff]/.test(block.text[offset] ?? "")) offset--;
        return { block: block.key, offset };
      };
      const phoneEdit = () => {
        const roll = random(100);
        const head = view.selection?.head;
        if (roll < 20 || !head) {
          const anchor = point();
          view.send({ type: "select", anchor, head: roll < 5 ? point() : anchor });
        } else if (roll < 60) {
          const text = typed[random(typed.length)]!;
          const collapsed =
            view.selection!.anchor.block === head.block &&
            view.selection!.anchor.offset === head.offset;
          if (collapsed && view.block(head.block).kind === "text") view.type(text);
          else
            view.send({
              type: "edit",
              from: view.selection!.anchor,
              to: head,
              text,
              applied: false,
            });
        } else if (roll < 70) {
          view.send({ type: "split" });
        } else if (roll < 82) {
          view.send({
            type: "delete",
            direction: random(2) ? "backward" : "forward",
            unit: "character",
          });
        } else {
          view.send({ type: "command", name: commands[random(commands.length)]! });
        }
      };
      const webEdit = () => {
        const blocks = textblocks(web.state.doc);
        const block = blocks[random(blocks.length)]!;
        const { doc } = web.state;
        // A browser never puts the caret inside a surrogate pair.
        const low = (pos: number) => /[\udc00-\udfff]/.test(doc.textBetween(pos, pos + 1, "", "x"));
        let at = block.from + random(block.to - block.from + 1);
        if (at < block.to && low(at)) at--;
        const roll = random(100);
        const tr = web.state.tr;
        if (roll < 50) tr.insertText(typed[random(typed.length)]!, at);
        else if (roll < 70 && at < block.to)
          tr.delete(at, at + 1 < block.to && low(at + 1) ? at + 2 : at + 1);
        else if (roll < 80) tr.split(at);
        else if (roll < 90 && at < block.to)
          tr.addMark(at, block.to, schema.marks.italic!.create());
        else if (roll < 95) return void web.undo();
        else tr.setSelection(TextSelection.create(tr.doc, at));
        web.dispatch(tr);
      };
      for (let step = 0; step < 1000; step++) {
        const roll = random(100);
        try {
          if (roll < 45) phoneEdit();
          else if (roll < 85) webEdit();
          else deliver();
          expectInStep(session, view);
        } catch (error) {
          throw new Error(`${source} step ${step}: ${String(error)}`, { cause: error });
        }
      }
      deliver();
      expect(structure(phoneDoc.getXmlFragment("default")), source).toEqual(
        structure(webDoc.getXmlFragment("default")),
      );
      expect(session.state.doc.eq(web.state.doc), source).toBe(true);
      expectInStep(session, view);
    }
  }, 60_000);

  // The binding writes and reads only the top-level children a change touched; y-prosemirror's
  // way reconciles the whole fragment. Driven by the same edits, both leave the same Yjs document.
  test("changes written and read per top-level child leave what reconciling everything leaves", () => {
    for (const [index, source] of [...edited, "tables"].entries()) {
      const initial = new Y.Doc();
      prosemirrorToYXmlFragment(docs[source]!, initial.getXmlFragment("default"));
      const webDoc = new Y.Doc();
      Y.applyUpdate(webDoc, Y.encodeStateAsUpdate(initial));
      const web = new HeadlessEditor(schema, webDoc.getXmlFragment("default"));
      const sides = [false, true].map((exhaustive) => {
        // One client id for both, so edits concurrent with the web's resolve in the same order.
        const doc = new Y.Doc();
        doc.clientID = 1;
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(initial));
        const { session, binding } = collaborate(config, doc.getXmlFragment("default"), {
          exhaustive,
        });
        const view = new ReferenceView(session);
        cleanups.push(() => {
          view.destroy();
          binding.destroy();
        });
        return { doc, session, view };
      });
      cleanups.push(() => web.destroy());
      webDoc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === NETWORK) return;
        for (const side of sides) Y.applyUpdate(side.doc, update, NETWORK);
      });
      const [fast, full] = sides as [(typeof sides)[number], (typeof sides)[number]];
      let seed = 7 + index;
      const random = (below: number) => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed % below;
      };
      const typed = ["a", " ", "-", "x", "1", "é", "😀"];
      const commands = ["bold", "bulletList", "blockquote", "indent", "outdent", "heading"];
      for (let step = 0; step < 400; step++) {
        const roll = random(100);
        const blocks = fast.view.blocks;
        expect(full.view.blocks.map((block) => block.key)).toEqual(
          blocks.map((block) => block.key),
        );
        const block = blocks[random(blocks.length)]!;
        // A native view never puts the caret inside a surrogate pair (see above).
        let offset = random(block.text.length + 1);
        if (/[\udc00-\udfff]/.test(block.text[offset] ?? "")) offset--;
        const point = { block: block.key, offset };
        for (const { view } of sides) {
          if (roll < 25) view.send({ type: "select", anchor: point, head: point });
          else if (roll < 55 && view.block(view.selection!.head.block).kind === "text")
            view.type(typed[roll % typed.length]!);
          else if (roll < 65) view.send({ type: "split" });
          else if (roll < 75)
            view.send({
              type: "delete",
              direction: roll % 2 ? "backward" : "forward",
              unit: "character",
            });
          else if (roll < 85)
            view.send({ type: "command", name: commands[roll % commands.length]! });
        }
        if (roll >= 85) {
          const spots = textblocks(web.state.doc);
          const spot = spots[random(spots.length)]!;
          const at = spot.from + random(spot.to - spot.from + 1);
          const tr = web.state.tr;
          if (roll < 93 || !canSplit(tr.doc, at)) tr.insertText(typed[random(typed.length)]!, at);
          else tr.split(at);
          web.dispatch(tr);
        }
        try {
          expect(structure(fast.doc.getXmlFragment("default"))).toEqual(
            structure(full.doc.getXmlFragment("default")),
          );
          expect(fast.session.state.doc.toJSON()).toEqual(full.session.state.doc.toJSON());
          expectInStep(fast.session, fast.view);
        } catch (error) {
          throw new Error(`${source} step ${step}: ${String(error)}`, { cause: error });
        }
      }
    }
  }, 60_000);

  // Return looks ahead at the rules on a document with a newline typed; that document is not the
  // session's, and the binding writes from its plugin's state.
  test("Return where it does nothing (in a table's cell) writes nothing to Yjs", () => {
    const { session, view, phoneDoc } = pair(docs.tables!);
    session.transact(session.state.tr.setSelection(TextSelection.create(session.state.doc, 4)));
    const before = structure(phoneDoc.getXmlFragment("default"));
    view.send({ type: "split" });
    expect(structure(phoneDoc.getXmlFragment("default"))).toEqual(before);
  });

  test("in a table drawn as a grid, cells typed in on both sides converge", () => {
    const table = parse("| A | B |\n| --- | --- |\n| c | d |\n").doc;
    const { session, view, web, deliver } = pair(table, { using: grid });
    const d = view.blocks.find((block) => block.text === "d")!.key;
    view.send({ type: "select", anchor: { block: d, offset: 1 }, head: { block: d, offset: 1 } });
    view.type("!");
    view.send({ type: "key", key: "Tab" });
    view.type("e");
    web.dispatch(web.state.tr.insertText("?", textblocks(web.state.doc)[0]!.to));
    deliver();
    const cells = (doc: PMNode) => {
      const text: string[] = [];
      doc.firstChild!.descendants((node) => void (node.isTextblock && text.push(node.textContent)));
      return text;
    };
    expect(cells(session.state.doc)).toEqual(["A?", "B", "c", "d!", "e", ""]);
    expect(web.state.doc.toJSON()).toEqual(session.state.doc.toJSON());
    expectInStep(session, view);
  });

  test("a remote edit in one block keeps every other block's node, key and block object", () => {
    const { session, view, web } = pair(docs.lists!, { live: true });
    // The first transaction adds the preset's trailing paragraph; measure from after it.
    const first = view.blocks[0]!.key;
    view.send({
      type: "select",
      anchor: { block: first, offset: 1 },
      head: { block: first, offset: 1 },
    });
    const textblockNodes = () => {
      const nodes: PMNode[] = [];
      session.state.doc.descendants((node) => void (node.isTextblock && nodes.push(node)));
      return nodes;
    };
    const nodesBefore = textblockNodes();
    const before = [...session.blocks];
    // The fourth textblock, "deeper", is nested three lists deep in the first top-level list.
    web.dispatch(web.state.tr.insertText("!", textblocks(web.state.doc)[3]!.to));

    const nodesAfter = textblockNodes();
    expect(nodesAfter[3]!.textContent).toBe("deeper!");
    expect(nodesAfter.filter((node, index) => node !== nodesBefore[index])).toEqual([
      nodesAfter[3]!,
    ]);
    const after = session.blocks;
    expect(after.map((block) => block.key)).toEqual(before.map((block) => block.key));
    const changed = after.filter((block, index) => block !== before[index]);
    expect(changed.map((block) => block.text)).toEqual(["deeper!"]);
    expectInStep(session, view);
  });

  test("undo takes back this person's edits and leaves the other person's", () => {
    const { session, view, web } = pair(parse("one\n\ntwo\n").doc, { live: true });
    const [first, second] = view.blocks;
    view.send({
      type: "select",
      anchor: { block: first!.key, offset: 3 },
      head: { block: first!.key, offset: 3 },
    });
    expect(view.type("A").format).toMatchObject({ canUndo: true, canRedo: false });
    view.send({
      type: "select",
      anchor: { block: second!.key, offset: 0 },
      head: { block: second!.key, offset: 0 },
    });
    web.dispatch(web.state.tr.insertText("B", textblocks(web.state.doc)[1]!.to));
    expect(view.text()).toBe("oneA\ntwoB");

    expect(view.send({ type: "key", key: "Mod-z" }).format).toMatchObject({
      canUndo: false,
      canRedo: true,
    });
    expect(view.text()).toBe("one\ntwoB");
    expect(web.state.doc.textBetween(0, web.state.doc.content.size, "\n")).toBe("one\ntwoB");
    expect(view.selection!.head).toEqual({ block: first!.key, offset: 3 });

    view.send({ type: "key", key: "Mod-Shift-z" });
    expect(view.text()).toBe("oneA\ntwoB");
    web.undo();
    expect(view.text()).toBe("oneA\ntwo");
    expectInStep(session, view);
  });

  test("undo after a Markdown shortcut takes back the shortcut, not the line typed before it", () => {
    const { view } = pair(parse("\n").doc, { live: true });
    view.send({
      type: "select",
      anchor: { block: view.blocks[0]!.key, offset: 0 },
      head: { block: view.blocks[0]!.key, offset: 0 },
    });
    for (const char of ["-", " ", "x"]) view.type(char);
    expect(view.blocks[0]!.containers.map((container) => container.type)).toEqual([
      "bulletList",
      "listItem",
    ]);
    view.send({ type: "key", key: "Mod-z" });
    expect(view.blocks.map((block) => [block.type, block.containers.length, block.text])).toEqual([
      ["paragraph", 0, "- "],
    ]);
  });

  test("carets cross between the phone and the web under the web's awareness fields", () => {
    const { session, binding, view, web, webDoc, webAwareness, syncAwareness } = pair(
      parse("hello\n\nworld\n").doc,
      { live: true },
    );
    const world = view.blocks[1]!.key;
    view.send({
      type: "select",
      anchor: { block: world, offset: 1 },
      head: { block: world, offset: 4 },
    });
    const webBinding = ySyncPluginKey.getState(web.state)!.binding;
    const webFragment = webBinding.type;
    webAwareness.setLocalStateField("user", { name: "Web", color: "#aa0000" });
    webAwareness.setLocalStateField("cursor", {
      anchor: absolutePositionToRelativePosition(2, webFragment, webBinding.mapping),
      head: absolutePositionToRelativePosition(2, webFragment, webBinding.mapping),
    });
    syncAwareness();

    // What the web's cursor plugin draws for the phone: positions 9 to 12 are "orl".
    const drawn = createDecorations(
      web.state,
      webAwareness,
      (own, client) => own !== client,
      () => ({}) as never,
      () => ({}),
    ).find();
    expect(drawn.map((decoration) => [decoration.from, decoration.to]).sort()).toEqual([
      [12, 12],
      [9, 12],
    ]);
    expect(binding.carets()).toEqual([
      { clientId: webDoc.clientID, user: { name: "Web", color: "#aa0000" }, anchor: 2, head: 2 },
    ]);
    // And the phone draws the web's caret, after "h".
    const attrs = { clientId: webDoc.clientID, name: "Web", color: "#aa0000" };
    expect(view.blocks[0]!.decorations).toEqual([
      { id: String(webDoc.clientID), group: "presence", type: "caret", attrs, from: 1, to: 1 },
    ]);
    expectInStep(session, view);
  });
}

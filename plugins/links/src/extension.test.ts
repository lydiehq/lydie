import { describe, expect, test } from "bun:test";

import { EditorState, getLydieSchema } from "@lydie/plugin-api/editor";
import type { DecorationSet, ProseMirrorNode, Transaction } from "@lydie/plugin-api/editor";

import { linkDecorations, transition, updateLinkDecorations } from "./extension.ts";

const schema = getLydieSchema();
const targets = {
  unresolved: new Set(["missing", "gone"]),
  icons: new Map([["notes", "📝"]]),
};
const TARGETS = ["missing", "gone", "notes", "other"];

function random(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

// What a set draws: each decoration's range and attributes (or a widget's key).
function drawn(set: DecorationSet, doc: ProseMirrorNode) {
  return set
    .find(0, doc.content.size)
    .map((d) => {
      const { type, spec } = d as unknown as { type: { attrs?: object }; spec: { key?: string } };
      return `${d.from}-${d.to}:${spec.key ?? JSON.stringify(type.attrs)}`;
    })
    .sort();
}

function randomEdit(state: EditorState, next: () => number): Transaction {
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const tr = state.tr;
  const size = state.doc.content.size;
  const textPositions: number[] = [];
  const wikiLinks: number[] = [];
  state.doc.descendants((node, pos) => {
    if (node.isTextblock)
      for (let i = 0; i <= node.content.size; i++) textPositions.push(pos + 1 + i);
    if (node.type.name === "wikiLink") wikiLinks.push(pos);
    return true;
  });
  const at = pick(textPositions);
  switch (Math.floor(next() * 9)) {
    case 0:
      return tr.insertText(pick(["x", " ", "word"]), at);
    case 1:
      return tr.insert(at, schema.nodes.wikiLink!.create({ target: pick(TARGETS) }));
    case 2: {
      const $at = state.doc.resolve(at);
      const to = Math.min($at.end(), at + 1 + Math.floor(next() * 4));
      return tr.addMark(at, to, schema.marks.link!.create({ href: pick(TARGETS) }));
    }
    case 3:
      return tr.removeMark(0, size, schema.marks.link);
    case 4: {
      const $at = state.doc.resolve(at);
      return tr.delete(at, Math.min($at.end(), at + 1 + Math.floor(next() * 3)));
    }
    case 5:
      return wikiLinks.length
        ? tr.setNodeAttribute(pick(wikiLinks), "target", pick(TARGETS))
        : tr.insertText("y", at);
    case 6:
      return tr.split(at);
    case 7: {
      // Join a block with the one before it (Backspace at its start).
      const $at = state.doc.resolve(at);
      const before = $at.before();
      return before > 0 && state.doc.resolve(before).nodeBefore?.isTextblock
        ? tr.join(before)
        : tr.insertText("z", at);
    }
    default:
      return tr.replaceWith(0, size, state.doc.content);
  }
}

describe("link decorations", () => {
  test("an edit redraws what a full pass over the document would, after random edits", () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const next = random(seed);
      const paragraph = (text: string, target: string) =>
        schema.nodes.paragraph!.create(null, [
          schema.text(text),
          schema.nodes.wikiLink!.create({ target }),
          schema.text(" and ", []),
          schema.text("a link", [schema.marks.link!.create({ href: target })]),
        ]);
      let state = EditorState.create({
        doc: schema.nodes.doc!.create(
          null,
          TARGETS.map((target, i) => paragraph(`Block ${i} `, target)),
        ),
      });
      let set = linkDecorations(state.doc, targets);
      expect(drawn(set, state.doc).length).toBeGreaterThan(0);
      for (let step = 0; step < 80; step++) {
        const tr = randomEdit(state, next);
        state = state.apply(tr);
        set = updateLinkDecorations(tr, set, targets);
        expect(drawn(set, state.doc)).toEqual(
          drawn(linkDecorations(state.doc, targets), state.doc),
        );
      }
    }
  });
});

describe("the link popover's state", () => {
  const para = schema.node("paragraph", null, [schema.text("hello world")]);
  const doc = schema.node("doc", null, [para]);
  const state = EditorState.create({ schema, doc });
  const editing = {
    mode: "edit" as const,
    hit: { kind: "href" as const, from: 7, to: 12, href: "https://x.test", text: "world" },
    from: 7,
    to: 12,
    text: "world",
  };

  test("the link editor's range follows edits made before it", () => {
    const tr = state.tr.insertText("abc ", 1);
    const next = transition(editing, { type: "doc", mapping: tr.mapping });
    expect(next).toMatchObject({
      mode: "edit",
      from: 11,
      to: 16,
      hit: { from: 11, to: 16 },
    });
    expect(tr.doc.textBetween(11, 16)).toBe("world");
  });

  test("an edit closes the menu and the preview", () => {
    const tr = state.tr.insertText("x", 1);
    const hit = editing.hit;
    expect(
      transition(
        { mode: "menu", hit, anchor: null, focus: false },
        { type: "doc", mapping: tr.mapping },
      ),
    ).toEqual({ mode: "closed" });
  });

  test("hover and selection are refused while editing", () => {
    const anchor = {} as HTMLElement;
    expect(transition(editing, { type: "hover", hit: editing.hit, anchor })).toBe(editing);
    expect(transition(editing, { type: "selection", hit: null, anchor: null })).toBe(editing);
    expect(transition(editing, { type: "unhover" })).toBe(editing);
    const menu = { mode: "menu" as const, hit: editing.hit, anchor: null, focus: true };
    expect(transition(menu, { type: "hover", hit: editing.hit, anchor })).toBe(menu);
    expect(transition(menu, { type: "selection", hit: { ...editing.hit }, anchor: null })).toBe(
      menu,
    );
  });
});

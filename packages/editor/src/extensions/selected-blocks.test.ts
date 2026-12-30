// Whole blocks and cells selected while someone else changes the page, as in
// packages/plume-yjs/src/selected-blocks.test.ts.
import { afterEach, beforeAll, expect, spyOn, test } from "bun:test";

import { BlockSelection } from "@lydie/plume";
import { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { createLydieExtensions, loadCollaboration } from "./index";

const cleanups: (() => void)[] = [];
beforeAll(() => loadCollaboration());
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

type Child = Y.XmlElement | string;
const element = (name: string, ...children: Child[]) => {
  const made = new Y.XmlElement(name);
  made.insert(
    0,
    children.map((child) => (typeof child === "string" ? new Y.XmlText(child) : child)),
  );
  return made;
};
const line = (text = "") => (text ? element("paragraph", text) : element("paragraph"));
const lines = (...texts: string[]) => texts.map(line);

function shared(...blocks: Y.XmlElement[]) {
  const theirs = new Y.Doc();
  const page = theirs.getXmlFragment("default");
  page.insert(0, blocks);
  const mine = new Y.Doc();
  Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs));
  mine.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "theirs") Y.applyUpdate(theirs, update, "mine");
  });
  let kept: Uint8Array[] | null = null;
  theirs.on("update", (update: Uint8Array, origin: unknown) => {
    if (kept) kept.push(update);
    else if (origin !== "mine") Y.applyUpdate(mine, update, "theirs");
  });
  // What they write from here on comes when it is told to.
  const late = () => {
    const updates: Uint8Array[] = (kept = []);
    return (index: number) => {
      kept = null;
      Y.applyUpdate(mine, updates[index]!, "theirs");
    };
  };
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: createLydieExtensions({ collaboration: { document: mine } }),
  });
  cleanups.push(() => editor.destroy());
  // The position in the line that says it.
  const lineAt = (text: string) => {
    let found = -1;
    editor.state.doc.descendants((node, pos) => {
      if (found < 0 && node.isTextblock && node.textContent === text) found = pos + 1;
    });
    return found;
  };
  const select = (anchor: string, head = anchor) => {
    const { doc, tr } = editor.state;
    editor.view.dispatch(
      tr.setSelection(BlockSelection.around(doc, lineAt(anchor), lineAt(head))!),
    );
  };
  const selectCells = (anchor: string, head: string) => {
    const { doc, tr } = editor.state;
    const cell = (text: string) => doc.resolve(lineAt(text)).before(-1);
    editor.view.dispatch(tr.setSelection(CellSelection.create(doc, cell(anchor), cell(head))));
  };
  const caret = (text: string) => {
    const { doc, tr } = editor.state;
    editor.view.dispatch(tr.setSelection(TextSelection.create(doc, lineAt(text))));
  };
  // As the browser gives it: TipTap's `keyboardShortcut` makes the steps again, each moved by the ones before.
  const key = (name: string) => {
    const mod = name.startsWith("Mod-");
    const event = new KeyboardEvent("keydown", { key: name.replace("Mod-", ""), ctrlKey: mod });
    editor.view.someProp("handleKeyDown", (handle) => handle(editor.view, event));
  };
  const texts = () => {
    const all: string[] = [];
    editor.state.doc.descendants((node) => void (node.isTextblock && all.push(node.textContent)));
    return all;
  };
  const selected = () => {
    const { selection } = editor.state;
    if (selection instanceof BlockSelection) {
      const { doc } = editor.state;
      const text = (pos: number) => doc.nodeAt(pos)!.textContent;
      return ["blocks", text(selection.anchorBlock), text(selection.headBlock)];
    }
    if (selection instanceof CellSelection)
      return [
        "cells",
        ...[selection.$anchorCell, selection.$headCell].map(($c) => $c.nodeAfter!.textContent),
      ];
    const kind = selection instanceof NodeSelection ? "node" : "text";
    return [kind, selection.$anchor.parent.textContent, selection.$head.parent.textContent];
  };
  const isDividerSelected = () => {
    const { doc, selection } = editor.state;
    let isIn = false;
    doc.nodesBetween(selection.from, selection.to, ({ type }) => {
      isIn ||= type.name === "horizontalRule";
    });
    return isIn && !selection.empty;
  };
  // The block at a position.
  const selectAt = (pos: number) => {
    const { doc, tr } = editor.state;
    editor.view.dispatch(
      tr.setSelection(BlockSelection.create(doc, pos, pos + doc.nodeAt(pos)!.nodeSize)),
    );
  };
  const selectedAt = () => editor.state.selection.from;
  const selectNode = (pos: number) =>
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
  const isObjectSelected = () => editor.state.selection instanceof NodeSelection;
  // By the number of a line on the page.
  const linesNow = () => {
    const all: { text: string; start: number }[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.isTextblock) all.push({ text: node.textContent, start: pos + 1 });
    });
    return all;
  };
  const putCaret = (index: number, offset: number, headIndex = index, headOffset = offset) => {
    const all = linesNow();
    const [anchor, head] = [
      [index, offset],
      [headIndex, headOffset],
    ].map(([own, by]) => all[own!]!.start + Math.min(by!, all[own!]!.text.length));
    const { doc, tr } = editor.state;
    editor.view.dispatch(tr.setSelection(TextSelection.create(doc, anchor!, head!)));
  };
  const caretNow = () => {
    const { $anchor, $head, empty } = editor.state.selection;
    const all = linesNow();
    const [anchor, head] = [$anchor, $head].map(
      ($end) =>
        `${$end.parent.textContent}|${$end.parentOffset}, ${all.findIndex(({ start }) => start === $end.start())}`,
    );
    return empty ? head! : `${anchor} to ${head}`;
  };
  const { binding } = ySyncPluginKey.getState(editor.state)!;
  return {
    page,
    binding,
    editor,
    select,
    selectAt,
    selectedAt,
    selectNode,
    isObjectSelected,
    caret,
    late,
    putCaret,
    caretNow,
    isDividerSelected,
    selectCells,
    key,
    texts,
    selected,
  };
}

const at = (page: Y.XmlFragment, ...path: number[]) =>
  path.reduce<Y.XmlFragment>((holder, index) => holder.get(index) as Y.XmlElement, page);
const write = (holder: Y.XmlFragment, offset: number, text: string) =>
  (holder.get(0) as unknown as Y.XmlText).insert(offset, text);

test.each([
  ["in another line", 3, "D!"],
  ["in the first of them", 1, "B!"],
  ["in the last", 2, "C!"],
] as const)("selected blocks stay so when someone types %s", (_where, index) => {
  for (const [anchor, head] of [
    ["B", "C"],
    ["C", "B"],
  ] as const) {
    const { page, select, key, texts, selected } = shared(...lines("A", "B", "C", "D"));
    select(anchor, head);
    write(at(page, index), 1, "!");
    const now = (text: string) => (index === "ABCD".indexOf(text) ? `${text}!` : text);
    expect(selected()).toEqual(["blocks", now(anchor), now(head)]);
    key("Backspace");
    expect(texts().filter(Boolean)).toEqual(["A", now("D")]);
    expect(page.toString()).not.toMatch(/[BC]/);
  }
});

test("one selected block goes whole after someone typed elsewhere, or in it", () => {
  for (const [index, left] of [
    [0, ["A!", "C"]],
    [1, ["A", "C"]],
  ] as const) {
    const { page, select, key, texts, selected } = shared(...lines("A", "B", "C"));
    select("B");
    write(at(page, index), 1, "!");
    expect(selected()[0]).toBe("blocks");
    key("Backspace");
    expect(texts()).toEqual([...left]);
  }
});

test("selected blocks someone deletes some of are what is left of them, or a caret where they were", () => {
  const { page, select, key, texts, selected } = shared(...lines("A", "B", "C", "D", "E"));
  select("B", "D");
  page.delete(1, 1);
  expect(selected()).toEqual(["blocks", "C", "D"]);
  page.delete(2, 1);
  expect(selected()).toEqual(["blocks", "C", "C"]);
  page.delete(1, 1);
  expect(selected()).toEqual(["text", "E", "E"]);
  key("Backspace");
  expect(texts()).toEqual(["AE"]);
});

test("selected items of a list, and a block in a quote, stay so", () => {
  const { page, select, selected } = shared(
    element("bulletList", ...lines("A", "B", "C").map((own) => element("listItem", own))),
    element("blockquote", ...lines("D", "E")),
    line("F"),
  );
  select("A", "B");
  write(at(page, 2), 0, "!");
  expect(selected()).toEqual(["blocks", "A", "B"]);
  page.insert(0, [line("new")]);
  expect(selected()).toEqual(["blocks", "A", "B"]);
  select("E");
  write(at(page, 2, 0), 0, "!");
  expect(selected()).toEqual(["blocks", "E", "E"]);
});

test("a selected block goes where someone moves it", () => {
  const { page, select, selected } = shared(line("top"), element("blockquote", ...lines("A", "B")));
  select("B");
  // As y-prosemirror may write it: the lines stay, and each has the other's words.
  page.doc!.transact(() => {
    for (const [index, text] of ["B", "A"].entries()) {
      const own = at(page, 1, index).get(0) as unknown as Y.XmlText;
      own.delete(0, own.length);
      own.insert(0, text);
    }
  });
  expect(selected()).toEqual(["blocks", "B", "B"]);
});

test("the line shown in an emptied quote stays selected", () => {
  const { page, select, selected } = shared(element("blockquote", line("A")), line("end"));
  at(page, 0).delete(0, 1);
  select("");
  write(at(page, 1), 0, "!");
  expect(selected()).toEqual(["blocks", "", ""]);
});

const table = () =>
  element(
    "table",
    ...[
      ["a", "b", "c"],
      ["d", "e", "f"],
      ["g", "h", "i"],
    ].map((row) => element("tableRow", ...row.map((text) => element("tableCell", line(text))))),
  );

test("selected cells stay so when someone types, and are what is left when a row goes", () => {
  for (const [from, to, left] of [
    ["d", "h", ["g", "h"]],
    ["h", "d", ["h", "g"]],
  ] as const) {
    const { page, selectCells, key, texts, selected } = shared(table(), line("end"));
    selectCells(from, to);
    expect(selected()).toEqual(["cells", from, to]);
    write(at(page, 1), 0, "!");
    write(at(page, 0, 0, 0, 0), 0, "!");
    expect(selected()).toEqual(["cells", from, to]);
    write(at(page, 0, 1, 1, 0), 1, "!");
    expect(selected()).toEqual(["cells", from, to]);
    at(page, 0).delete(1, 1);
    expect(selected()).toEqual(["cells", ...left]);
    key("Backspace");
    expect(texts().slice(0, 6)).toEqual(["!a", "b", "c", "", "", "i"]);
  }
});

test("a selected object or block someone deletes does not leave the next one selected", () => {
  const { page, editor, selected } = shared(
    line("A"),
    element("horizontalRule"),
    element("horizontalRule"),
    ...lines("B", "C"),
  );
  editor.commands.setNodeSelection(3);
  expect(selected()[0]).toBe("node");
  at(page, 3);
  write(at(page, 0), 1, "!");
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  expect(editor.state.selection.from).toBe(4);
  page.delete(1, 1);
  expect(selected()).toEqual(["text", "B", "B"]);
  editor.commands.setNodeSelection(5);
  expect(selected()[0]).toBe("node");
  page.delete(2, 1);
  expect(editor.state.selection).toBeInstanceOf(TextSelection);
});

test("undo selects again the blocks it brings back, also after a redo", () => {
  const { select, key, texts, selected } = shared(...lines("A", "B", "C", "D"));
  select("B", "C");
  key("Backspace");
  expect(texts()).not.toContain("B");
  key("Mod-z");
  expect(texts()).toEqual(["A", "B", "C", "D"]);
  expect(selected()).toEqual(["blocks", "B", "C"]);
  key("Mod-y");
  expect(texts()).not.toContain("B");
  key("Mod-z");
  expect(selected()).toEqual(["blocks", "B", "C"]);
});

// Text beside blocks, or a block nobody here knows: the page does not fit, and shows the rest.
test("selected blocks beside what is not shown stay the ones that are, and nothing is caught", () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => said.mockRestore());
  const STRAYS: Record<string, () => Y.XmlElement | Y.XmlText> = {
    "loose text": () => new Y.XmlText("loose"),
    "an unknown block": () => element("kanban", line("card")),
  };
  const items = () =>
    element("bulletList", ...lines("A", "B", "C").map((own) => element("listItem", own)));
  for (const [name, stray] of Object.entries(STRAYS))
    for (const inList of [false, true])
      for (const [anchor, head] of [
        ["A", "A"],
        ["B", "C"],
        ["C", "C"],
      ] as const) {
        const what = `${name}, ${inList ? "in a list" : "on the page"}, ${anchor} to ${head}`;
        const { page, select, selected, key, texts } = shared(
          ...(inList ? [items()] : lines("A", "B", "C")),
          line("end"),
        );
        select(anchor, head);
        const holder = inList ? at(page, 0) : page;
        holder.insert(1, [stray()]);
        write(at(page, page.length - 1), 0, "1");
        // Where the list is not shown there is nothing to select.
        const isShown = texts().includes("A");
        if (isShown) expect(selected(), what).toEqual(["blocks", anchor, head]);
        holder.delete(1, 1);
        write(at(page, page.length - 1), 0, "2");
        expect(texts(), what).toContain("21end");
        if (!isShown) continue;
        expect(selected(), what).toEqual(["blocks", anchor, head]);
        key("Backspace");
        for (const text of ["A", "B", "C"])
          expect(texts().includes(text), `${what}: ${text}`).toBe(text < anchor || text > head);
      }
  expect(said.mock.calls).toEqual([]);
});

// In whatever order the updates come, and what is shown while some are missing.
test.each([
  [
    // The list item is shown without a line until the update that was missing comes.
    "a line that was missing is shown",
    () => [
      element("bulletList", element("listItem", line("A"))),
      element("horizontalRule"),
      line("end"),
    ],
    [
      (page: Y.XmlFragment) => write(at(page, 2), 0, "x"),
      (page: Y.XmlFragment) => (at(page, 2, 0) as unknown as Y.XmlText).delete(0, 1),
      (page: Y.XmlFragment) => at(page, 0, 0).delete(0, 1),
    ],
    [1, 2, 0],
  ],
  [
    // Only the divider is there for a moment.
    "a page had no line for a while",
    () => [element("bulletList", element("listItem", line("A"))), element("horizontalRule")],
    [
      (page: Y.XmlFragment) => page.insert(2, [element("horizontalRule")]),
      (page: Y.XmlFragment) => {
        page.delete(0, 1);
        page.insert(0, [line("B")]);
      },
    ],
    [1, 0],
  ],
] as const)("no other block is selected when %s", (_name, blocks, edits, order) => {
  for (const isCaret of [false, true]) {
    const { page, select, caret, late, isDividerSelected } = shared(...blocks());
    if (isCaret) caret("A");
    else select("A");
    const deliver = late();
    for (const edit of edits) page.doc!.transact(() => edit(page));
    for (const index of order) deliver(index);
    expect(isDividerSelected(), isCaret ? "from a caret" : "from a block").toBe(false);
  }
});

// An empty block is read once more when the update that was missing comes, though that was about another.
test("a block someone put there stays selected when a missing update comes", () => {
  const { page, select, late, selected, isDividerSelected } = shared(
    line("A"),
    element("horizontalRule"),
    line("end"),
  );
  const third = new Y.Doc();
  Y.applyUpdate(third, Y.encodeStateAsUpdate(page.doc!));
  third.on("update", (update: Uint8Array) => Y.applyUpdate(page.doc!, update));
  const deliver = late();
  const words = at(page, 2, 0) as unknown as Y.XmlText;
  words.insert(0, "x");
  words.delete(0, 1);
  third.transact(() => {
    const theirs = third.getXmlFragment("default");
    theirs.delete(0, 1);
    theirs.insert(0, [element("bulletList", element("listItem", line()))]);
  });
  deliver(1);
  deliver(2);
  select("");
  expect(selected()).toEqual(["blocks", "", ""]);
  deliver(0);
  expect(selected()).toEqual(["blocks", "", ""]);
  expect(isDividerSelected()).toBe(false);
});

test("undo selects no other block when the ones it had are gone", () => {
  for (const which of ["A", "B"]) {
    const { page, select, caret, key, isDividerSelected } = shared(
      element("blockquote", ...lines("A", "B")),
      element("horizontalRule"),
      line("end"),
    );
    select(which);
    key("Backspace");
    caret("end");
    page.delete(0, 1);
    key("Mod-z");
    expect(isDividerSelected(), which).toBe(false);
  }
});

// Backspace would take what they have just written.
test("a block someone adds between selected ones is not selected, nor what is past it", () => {
  for (const [anchor, head, kept] of [
    ["B", "D", ["B", "C"]],
    ["D", "B", ["D", "D"]],
  ] as const) {
    const { page, select, key, texts, selected } = shared(...lines("A", "B", "C", "D", "E"));
    select(anchor, head);
    page.insert(3, [line("new")]);
    expect(selected(), anchor).toEqual(["blocks", ...kept]);
    key("Backspace");
    expect(texts().filter(Boolean)).toEqual(
      anchor === "B" ? ["A", "new", "D", "E"] : ["A", "B", "C", "new", "E"],
    );
  }
});

test("a row or a column someone adds inside selected cells is not selected, nor what is past it", () => {
  const cell = (text: string) => element("tableCell", line(text));
  const addRow = (page: Y.XmlFragment) =>
    at(page, 0).insert(1, [element("tableRow", ...["x", "y", "z"].map(cell))]);
  const addColumn = (page: Y.XmlFragment) =>
    ["x", "y", "z"].forEach((text, row) => at(page, 0, row).insert(1, [cell(text)]));
  for (const [add, anchor, head, now, left] of [
    [addRow, "a", "h", ["a", "b"], "cxyzdefghi"],
    [addRow, "h", "a", ["h", "d"], "abcxyzfi"],
    [addRow, "b", "g", ["b", "a"], "cxyzdefghi"],
    [addColumn, "a", "h", ["a", "g"], "xbcyefzhi"],
    [addColumn, "h", "a", ["h", "b"], "axcdyfgzi"],
  ] as const) {
    const { page, selectCells, key, texts, selected } = shared(table(), line("end"));
    selectCells(anchor, head);
    page.doc!.transact(() => add(page));
    const what = `${add.name}, ${anchor} to ${head}`;
    expect(selected(), what).toEqual(["cells", ...now]);
    key("Backspace");
    expect(texts().join(""), what).toBe(`${left}end`);
  }
});

// Which of two that say the same is selected goes by the element, never by what it says.
test("of two blocks that say the same, the one that was selected stays so when its words are written again", () => {
  const image = () => {
    const made = element("image");
    made.setAttribute("src", "https://a.b/c.png");
    return made;
  };
  const KINDS: Record<string, () => Y.XmlElement[]> = {
    paragraphs: () => [line("same"), line("same")],
    quotes: () => [element("blockquote", line("same")), element("blockquote", line("same"))],
    items: () => [element("bulletList", ...[0, 1].map(() => element("listItem", line("same"))))],
    images: () => [image(), image()],
  };
  for (const [kind, blocks] of Object.entries(KINDS))
    for (const index of [0, 1]) {
      const { page, selectAt, selectedAt, key } = shared(...blocks(), line("end"));
      const holder = kind === "items" ? at(page, 0) : page;
      const own = holder.get(index) as Y.XmlElement;
      const other = holder.get(1 - index) as Y.XmlElement;
      const start = kind === "items" ? 1 : 0;
      const sizes = { paragraphs: 6, quotes: 8, items: 8, images: 1 }[kind]!;
      const places = [start, start + sizes];
      selectAt(places[index]!);
      page.doc!.transact(() => {
        if (kind === "images") return own.setAttribute("alt", "new");
        let text: unknown = own;
        while (!(text instanceof Y.XmlText)) text = (text as Y.XmlElement).get(0);
        text.delete(0, text.length);
        text.insert(0, "else");
      });
      const what = `${kind}, ${index}`;
      expect(selectedAt(), what).toBe(index ? start + sizes : start);
      key("Backspace");
      expect(other._item!.deleted, what).toBe(false);
      expect(own._item!.deleted, what).toBe(true);
    }
});

test("a moved block is found where its words are now, though another said the same all along", () => {
  const { page, select, selected, selectedAt } = shared(...lines("same", "B", "C", "same"));
  select("B");
  page.doc!.transact(() => {
    for (const [index, text] of [
      [1, "C"],
      [2, "B"],
    ] as const) {
      const own = at(page, index).get(0) as unknown as Y.XmlText;
      own.delete(0, own.length);
      own.insert(0, text);
    }
  });
  expect(selected()).toEqual(["blocks", "B", "B"]);
  expect(selectedAt()).toBe(9);
});

test("a selected object is no obstacle to text beside blocks, however long", () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => said.mockRestore());
  const words = "more words than there are on all of the page";
  for (const pos of [1, 3])
    for (const inQuote of [false, true])
      for (const index of [0, 1, 2]) {
        const { page, selectNode, selectedAt, isObjectSelected } = shared(
          element("blockquote", element("horizontalRule")),
          element("horizontalRule"),
          line("end"),
        );
        selectNode(pos);
        const holder = inQuote ? at(page, 0) : page;
        const place = Math.min(index, holder.length);
        holder.insert(place, [new Y.XmlText(words)]);
        holder.insert(place, [new Y.XmlText(words)]);
        holder.delete(place, 2);
        const what = `${pos}, ${inQuote ? "in the quote" : "on the page"}, ${place}`;
        expect(isObjectSelected() && selectedAt() !== pos, what).toBe(false);
      }
  expect(said.mock.calls.map(([what]) => what)).toEqual([]);
});

test("an object selected in a line is never the one beside it that says the same", () => {
  const object = () => {
    const made = element("wikiLink");
    made.setAttribute("target", "same");
    return made;
  };
  for (const index of [0, 1]) {
    const { page, selectNode, selectedAt, isObjectSelected } = shared(
      element("paragraph", "ab", object(), object(), "cd"),
      line("end"),
    );
    const words = at(page, 0);
    const [own, other] = [words.get(1 + index), words.get(2 - index)] as [
      Y.XmlElement,
      Y.XmlElement,
    ];
    selectNode(3 + index);
    words.insert(1 + index, [object()]);
    expect(selectedAt(), String(index)).toBe(4 + index);
    write(words, 0, "zz");
    expect(selectedAt(), String(index)).toBe(6 + index);
    expect(isObjectSelected()).toBe(true);
    words.delete(2 + index, 1);
    expect(isObjectSelected()).toBe(false);
    expect(selectedAt(), String(index)).toBe(6 + index);
    expect([own._item!.deleted, other._item!.deleted]).toEqual([true, false]);
  }
});

// Where the caret is, as "line text|offset, line n".
test("a caret whose line someone deletes stays where the line was", () => {
  const list = (...texts: string[]) =>
    element("bulletList", ...texts.map((text) => element("listItem", line(text))));
  const remove = (index: number) => (page: Y.XmlFragment) => page.delete(index, 1);
  const cases: [string, () => Y.XmlElement[], number, (page: Y.XmlFragment) => void, string][] = [
    ["another says the same", () => lines("same", "X", "same", "end"), 0, remove(0), "X|0, 0"],
    [
      "the one before says the same",
      () => lines("same", "X", "same", "end"),
      2,
      remove(2),
      "end|0, 2",
    ],
    ["none does", () => lines("same", "X", "Y", "end"), 0, remove(0), "X|0, 0"],
    ["the last", () => lines("X", "same"), 1, remove(1), "X|1, 0"],
    [
      "in a list",
      () => [list("same", "X", "same"), line("same")],
      1,
      (page) => at(page, 0).delete(1, 1),
      "same|0, 1",
    ],
    [
      "with all it was in",
      () => [line("X"), list("same"), line("Y"), list("same")],
      1,
      remove(1),
      "Y|0, 1",
    ],
    [
      "a new one that says the same comes elsewhere: moved",
      () => lines("same", "X", "Y"),
      0,
      (page) => {
        page.delete(0, 1);
        page.insert(2, [line("same")]);
      },
      "same|2, 2",
    ],
    [
      "moved, and one said the same all along",
      () => lines("same", "X", "same", "Y"),
      0,
      (page) => {
        page.delete(0, 1);
        page.insert(3, [line("same")]);
      },
      "same|2, 3",
    ],
    [
      "made a heading",
      () => lines("X", "same", "same"),
      1,
      (page) => {
        page.delete(1, 1);
        page.insert(1, [element("heading", "same")]);
      },
      "same|2, 1",
    ],
    [
      "made a heading and typed in",
      () => lines("X", "same", "same"),
      1,
      (page) => {
        page.delete(1, 1);
        page.insert(1, [element("heading", "same!")]);
      },
      "same!|2, 1",
    ],
    [
      "empty, made a list",
      () => [line("X"), line(), line("Y")],
      1,
      (page) => {
        page.delete(1, 1);
        page.insert(1, [element("bulletList", element("listItem", line()))]);
      },
      "|0, 1",
    ],
    [
      "joined to the line before",
      () => lines("X", "same", "same"),
      1,
      (page) => {
        page.delete(1, 1);
        (at(page, 0).get(0) as unknown as Y.XmlText).insert(1, "same");
      },
      "Xsame|3, 0",
    ],
  ];
  for (const [name, blocks, index, change, expected] of cases) {
    const { page, putCaret, caretNow } = shared(...blocks());
    putCaret(index, 2);
    page.doc!.transact(() => change(page));
    expect(caretNow(), name).toBe(expected);
  }
});

test("both ends of a selection stay so, each where its line was", () => {
  const { page, putCaret, caretNow } = shared(...lines("same", "X", "same", "Y", "same"));
  putCaret(0, 2, 2, 3);
  page.delete(2, 1);
  expect(caretNow()).toBe("same|2, 0 to Y|0, 2");
});

// y-tiptap compares what they say where it has no notes of them, as after an error, and for the last two of a list.
test.each([false, true])(
  "of blocks that say the same, the one that is changed is written (notes lost: %p)",
  (isLost) => {
    const KINDS: Record<string, (count: number) => Y.XmlElement[]> = {
      lines: (count) => Array.from({ length: count }, () => line("same")),
      quotes: (count) => Array.from({ length: count }, () => element("blockquote", line("same"))),
      items: (count) => [
        element(
          "bulletList",
          ...Array.from({ length: count }, () => element("listItem", line("same"))),
        ),
      ],
    };
    const wordsOf = (element: Y.XmlFragment): string => {
      const child = element.get(0) as unknown;
      return child instanceof Y.XmlText ? child.toString() : wordsOf(child as Y.XmlFragment);
    };
    for (const [kind, blocks] of Object.entries(KINDS))
      for (const count of [2, 3])
        for (let index = 0; index < count; index++)
          for (const edit of ["type", "split", "delete"]) {
            const { page, binding, editor, putCaret, key } = shared(
              line("top"),
              ...blocks(count),
              line("end"),
            );
            const all = Array.from({ length: count }, (_, own) =>
              kind === "items" ? at(page, 1, own) : at(page, 1 + own),
            );
            putCaret(1 + index, 2);
            if (isLost) binding.mapping.clear();
            const { tr, selection } = editor.state;
            const depth = selection.$from.depth - (kind === "lines" ? 0 : 1);
            if (edit === "type") editor.view.dispatch(tr.insertText("!"));
            else if (edit === "split") key("Enter");
            else
              editor.view.dispatch(
                tr.delete(selection.$from.before(depth), selection.$from.after(depth)),
              );
            const what = `${edit} ${index} of ${count} ${kind}`;
            for (const [own, element] of all.entries()) {
              expect(element._item!.deleted, what).toBe(own === index && edit === "delete");
              if (own !== index) expect(wordsOf(element), what).toBe("same");
              else if (edit === "type") expect(wordsOf(element), what).toBe("sa!me");
            }
          }
  },
);

test("nothing is deleted from a page that is locked", () => {
  const { page, editor } = shared(...lines("A", "B", "C"));
  page.insert(3, [element("kanban")]);
  const locked = page.toString();
  const { tr, doc } = editor.state;
  editor.view.dispatch(
    tr.delete(doc.child(0).nodeSize, doc.child(0).nodeSize + doc.child(1).nodeSize),
  );
  expect(page.toString()).toBe(locked);
});

test("a line deleted deep in the page does not come back when someone writes beside it", () => {
  const { page, editor, texts } = shared(
    element("blockquote", element("bulletList", element("listItem", ...lines("one", "two")))),
    line("end"),
  );
  editor.view.dispatch(editor.state.tr.delete(8, 13));
  expect(texts()).toEqual(["one", "end"]);
  // The quote is read again then, and what is in it as it was noted.
  at(page, 0).insert(1, [line("new")]);
  expect(texts()).toEqual(["one", "new", "end"]);
  expect(page.toString()).not.toContain("two");
});

test("a caret is found again after several changes that come at once", () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => said.mockRestore());
  const { page, binding, putCaret, caretNow } = shared(...lines("A", "B", "C", "last"));
  putCaret(3, 4);
  const second = () => {
    binding.doc.off("afterTransaction", second);
    page.delete(1, 1);
  };
  binding.doc.on("afterTransaction", second);
  page.delete(0, 2);
  expect(caretNow()).toBe("C|1, 0");
  expect(said.mock.calls.map(([what]) => what)).toEqual([]);
});

// y-prosemirror writes lines that change places by the words that differ, each in the line that was there.
test("a caret goes with its line when lines change places, whatever they have in common", () => {
  const LINES: Record<string, string[]> = {
    "the same end": ["First item", "Second item"],
    "the same start": ["Item one", "Item two"],
    "all but one word the same": ["Buy red apples today", "Buy green apples today"],
    "one is the end of the other": ["one two", "two"],
    "one is the start of the other": ["one", "one two"],
    "three, turned round": ["First item", "Second item", "Third item"],
    "three, the last one first": ["Buy red apples", "Buy ripe apples", "Buy apples"],
  };
  // What a line says, by as few letters as it takes.
  const say = (text: Y.XmlText, words: string) => {
    const old = text.toString();
    let start = 0;
    while (start < Math.min(old.length, words.length) && old[start] === words[start]) start++;
    let end = 0;
    const most = Math.min(old.length, words.length) - start;
    while (end < most && old[old.length - 1 - end] === words[words.length - 1 - end]) end++;
    text.delete(start, old.length - start - end);
    text.insert(start, words.slice(start, words.length - end));
  };
  const lost: string[] = [];
  for (const [name, words] of Object.entries(LINES))
    for (const inList of [false, true])
      for (const by of name.startsWith("three") ? [1, 2] : [1])
        for (const [index, own] of words.entries())
          for (let offset = 0; offset <= own.length; offset++) {
            const { page, putCaret, caretNow } = shared(
              line("top"),
              ...(inList
                ? [element("bulletList", ...words.map((each) => element("listItem", line(each))))]
                : lines(...words)),
              line("end"),
            );
            putCaret(1 + index, offset);
            page.doc!.transact(() => {
              words.forEach((_, place) => {
                const holder = inList ? at(page, 1, place, 0) : at(page, 1 + place);
                say(holder.get(0) as unknown as Y.XmlText, words[(place + by) % words.length]!);
              });
            });
            const place = (index - by + words.length) % words.length;
            const want = `${own}|${offset}, ${1 + place}`;
            const is = caretNow();
            if (is !== want) lost.push(`${name}, ${inList ? "list" : "page"}: ${is}, not ${want}`);
          }
  expect(lost).toEqual([]);
});

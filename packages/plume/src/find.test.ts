import { describe, expect, test } from "bun:test";

import { parse, schema } from "@lydie/markdown";

import { open, preset } from "../test/open";
import { ReferenceView } from "../test/view";
import { Session } from "./index";
import type { BlockDefinition, SessionConfig } from "./index";

const FOLDED =
  "a cat\n\n> [!note]- Closed\n> hidden cat\n>\n> > [!tip]- Inner\n> > deep cat\n\nCat **c**at\n";

function reader(markdown: string, config: Partial<SessionConfig> = {}) {
  const doc = parse(markdown).doc;
  const session = new Session({ ...preset, schema, doc, mac: true, ...config });
  return { session, view: new ReferenceView(session) };
}

const texts = (view: ReferenceView) => view.blocks.map((block) => block.text);
const inStep = (session: Session, view: ReferenceView) =>
  expect(view.blocks).toEqual([...session.blocks]);
// The marked text of each match on screen, the current one in brackets.
const marked = (view: ReferenceView) =>
  view.blocks.flatMap((block) =>
    (block.decorations ?? [])
      .filter((piece) => piece.group === "find")
      .map((piece) => {
        const text = block.text.slice(piece.from, piece.to);
        return piece.attrs.current ? `[${text}]` : text;
      }),
  );

describe("find in the page", () => {
  test("goes through every match, any case and across marks, and opens a fold in the view alone", () => {
    const { session, view } = open(FOLDED);
    const before = session.state.doc;
    const keys = view.blocks.map((block) => block.key);
    const first = session.find({ query: "cat" });
    expect(first.find).toMatchObject({ query: "cat", count: 5, current: 0 });
    expect(marked(view)).toEqual(["[cat]", "Cat", "cat"]);
    session.find({ step: 1 });
    expect(texts(view)).toEqual(["a cat", "hidden cat", "\uFFFC", "Cat cat"]);
    expect(marked(view)).toEqual(["cat", "[cat]", "Cat", "cat"]);
    expect(view.blocks[1]!.containers[0]!.style.fold).toBe("open");
    const outer = view.blocks[1]!.key;
    session.find({ step: 1 });
    expect(marked(view)).toEqual(["cat", "cat", "[cat]", "Cat", "cat"]);
    // The fold both matches are in stays open, with the blocks it had.
    expect(view.blocks[1]!.key).toBe(outer);
    session.find({ step: 1 });
    expect(texts(view)).toEqual(["a cat", "\uFFFC", "Cat cat"]);
    session.find({ step: -1 });
    expect(session.find({ close: true }).find).toBeUndefined();
    expect(texts(view)).toEqual(["a cat", "\uFFFC", "Cat cat"]);
    expect(view.blocks[0]!.key).toBe(keys[0]!);
    expect(session.state.doc).toBe(before);
    inStep(session, view);
  });

  test("a match chosen in a fold opens it in the document, but not as a step to undo", () => {
    const { session, view } = open(FOLDED);
    session.find({ query: "deep" });
    const update = session.find({ close: true, select: true });
    const block = view.blocks[2]!;
    expect(block.text).toBe("deep cat");
    expect(update.selection).toEqual({
      anchor: { block: block.key, offset: 0 },
      head: { block: block.key, offset: 4 },
    });
    expect(session.state.doc.child(1).attrs.fold).toBe("+");
    expect(update.format.canUndo).toBe(false);
    inStep(session, view);
  });

  test("going into what a find opened opens it for good; a caret stays where it is put", () => {
    const { session, view } = open(FOLDED);
    session.find({ query: "hidden" });
    const at = { block: view.blocks[1]!.key, offset: 6 };
    view.send({ type: "select", anchor: at, head: at });
    expect(view.selection).toEqual({ anchor: at, head: at });
    view.type("!");
    session.find({ close: true });
    expect(texts(view)).toEqual(["a cat", "hidden! cat", "\uFFFC", "Cat cat"]);
    inStep(session, view);
  });

  test("follows typing: new matches appear, broken ones go, the others keep their ids", () => {
    const { session, view, caret } = open("cat\n\ndog\n\ncat\n");
    session.find({ query: "cat" });
    session.find({ step: 1 });
    const last = view.blocks[2]!;
    caret(1, 3);
    for (const char of " ca") view.type(char);
    expect(view.last!.find).toMatchObject({ count: 2, current: 1 });
    expect(view.type("t").find).toMatchObject({ count: 3, current: 2 });
    expect(view.blocks[2]).toBe(last);
    caret(0, 1);
    expect(view.type("x").find).toMatchObject({ count: 2, current: 1 });
    expect(marked(view)).toEqual(["cat", "[cat]"]);
    inStep(session, view);
  });

  test("random edits leave the same matches as a search from the start", () => {
    const { session, view, caret } = open("aba\n\n- ab\n- ba\n\n> [!note]- x\n> ab\n\nab ab\n");
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    session.find({ query: "ab" });
    for (let step = 0; step < 400; step++) {
      const index = random(view.blocks.length);
      const roll = random(10);
      if (view.blocks[index]!.kind !== "text") continue;
      caret(index, random(view.blocks[index]!.text.length + 1));
      if (roll < 6) view.type("ab "[random(3)]!);
      else if (roll < 7) view.send({ type: "split" });
      else if (roll < 9) view.send({ type: "delete", direction: "backward", unit: "character" });
      else session.find({ step: 1 });
      const fresh = new Session({ ...preset, schema, doc: session.state.doc });
      expect(session.decorations.get("find")?.map(({ from, to }) => [from, to])).toEqual(
        fresh.find({ query: "ab" }).find!.count
          ? fresh.decorations.get("find")!.map(({ from, to }) => [from, to])
          : undefined,
      );
      inStep(session, view);
    }
  });
});

describe("folds in the view", () => {
  test("a reader opens and closes them without changing the document", () => {
    const { session, view } = reader(FOLDED, { editable: false });
    const before = session.state.doc;
    const tap = (name: string) => view.send({ type: "event", key: view.blocks[1]!.key, name });
    expect(tap("unfold").handled).toBe(true);
    expect(texts(view)).toEqual(["a cat", "hidden cat", "\uFFFC", "Cat cat"]);
    const callout = view.blocks[1]!.containers[0]!;
    expect(callout.style.fold).toBe("open");
    view.send({ type: "event", key: callout.key, name: "toggle" });
    expect(texts(view)).toEqual(["a cat", "\uFFFC", "Cat cat"]);
    expect(session.state.doc).toBe(before);
    inStep(session, view);
  });

  test("a definition that says what is foldable lets a reader fold an open one, and marks it", () => {
    const { definitions } = preset;
    const callout = definitions.blocks.callout as Extract<BlockDefinition, { tier: "container" }>;
    const foldable = (node: { attrs: { fold?: unknown } }) => Boolean(node.attrs.fold);
    const blocks = { ...definitions.blocks, callout: { ...callout, foldable } };
    const { session, view } = reader("> [!note]+ Open\n> one\n\n> [!note] Plain\n> two\n", {
      definitions: { ...definitions, blocks },
      editable: false,
    });
    const marks = () => view.blocks.map((block) => block.containers[0]!.style.fold);
    expect(marks()).toEqual(["open", undefined]);
    const toggle = (index: number) =>
      view.send({ type: "event", key: view.blocks[index]!.containers[0]!.key, name: "toggle" });
    expect(toggle(1).handled).toBe(false);
    expect(toggle(0).handled).toBe(true);
    expect(texts(view)).toEqual(["\uFFFC", "two"]);
    expect(marks()).toEqual(["closed", undefined]);
    toggle(0);
    expect(texts(view)).toEqual(["one", "two"]);
    inStep(session, view);
  });

  test("nothing typed or deleted reaches what a fold hides when its caret is in there", () => {
    const { session, view, caret } = open("before\n\n> [!note]+ Open\n> inside\n\nafter\n");
    caret(1, 3);
    const callout = view.blocks[1]!.containers[0]!.key;
    view.send({ type: "event", key: callout, name: "toggle" });
    const closed = session.state.doc;
    const row = view.blocks[1]!.key;
    expect(view.selection?.head).toEqual({ block: row, offset: 0 });
    const at = view.selection!.head;
    const typed = view.send({ type: "edit", from: at, to: at, text: "x", applied: true });
    expect(typed.handled).toBe(false);
    expect(typed.patches).toHaveLength(1);
    expect(session.state.doc).toBe(closed);
    // It is the whole callout that is selected now, so the next Backspace takes that.
    expect(view.selection).toEqual({
      anchor: { block: row, offset: 0 },
      head: { block: row, offset: 1 },
    });
    view.send({ type: "delete", direction: "backward", unit: "character" });
    expect(texts(view)).toEqual(["before", "after"]);
    inStep(session, view);
  });

  test("Backspace with the caret in a fold only selects it, as Backspace after an object does", () => {
    const { session, view, caret } = open("> [!note]+ Open\n> inside\n\nafter\n");
    caret(0, 3);
    view.send({ type: "event", key: view.blocks[0]!.containers[0]!.key, name: "toggle" });
    const closed = session.state.doc;
    view.send({ type: "key", key: "Backspace" });
    expect(session.state.doc).toBe(closed);
    view.send({ type: "command", name: "undo" });
    expect(texts(view)).toEqual(["inside", "after"]);
    inStep(session, view);
  });

  test("a selection that ends on a fold's row takes all of it or none, never a part", () => {
    const { session, view, at } = open("before\n\n> [!note]- Closed\n> one\n>\n> two\n\nafter\n");
    const text = () => {
      const { from, to } = session.state.selection;
      return session.state.doc.textBetween(from, to, "|");
    };
    view.send({ type: "select", anchor: at(0, 3), head: at(1, 1) });
    expect(text()).toBe("ore|one|two|");
    expect(view.selection!.head).toEqual(at(2, 0));
    view.send({ type: "select", anchor: at(0, 3), head: at(1, 0) });
    expect(text()).toBe("ore");
    view.send({ type: "select", anchor: at(2, 2), head: at(1, 0) });
    expect(text()).toBe("|one|two|af");
    view.send({ type: "edit", from: at(0, 6), to: at(1, 1), text: "", applied: false });
    expect(texts(view)).toEqual(["before", "after"]);
    inStep(session, view);
  });
});

describe("other decorations", () => {
  test("a comment is placed by its quote, the right one of several, and says when it is gone", () => {
    const { session, view } = open("one word here\n\nanother word there\n");
    const word = { quote: "word", prefix: "another ", suffix: " there" };
    const update = session.setDecorations("threads", [
      { id: "t1", type: "comment", quote: word },
      { id: "t2", type: "comment", quote: { quote: "nowhere" } },
      {
        id: "t3",
        type: "comment",
        anchor: { block: view.blocks[0]!.key, offset: 0 },
        head: { block: view.blocks[0]!.key, offset: 3 },
      },
    ]);
    expect(update.unplaced).toEqual(["t2"]);
    expect(view.blocks[1]!.decorations).toMatchObject([{ id: "t1", from: 8, to: 12 }]);
    expect(view.blocks[0]!.decorations).toMatchObject([{ id: "t3", from: 0, to: 3 }]);
    const block = view.blocks[1]!.key;
    const range = { anchor: { block, offset: 8 }, head: { block, offset: 12 } };
    expect(session.quote(range)).toEqual({ ...word, prefix: "one word here\nanother " });
    expect(view.send({ type: "key", key: "Escape" }).unplaced).toBeUndefined();
  });

  test("a quote runs over blocks, whitespace and links by what they show", () => {
    const { session, view } = open("see [[Note|the note]] now\n\nand  then\n");
    session.setDecorations("threads", [
      { id: "t", type: "comment", quote: { quote: "the note now and then" } },
    ]);
    expect(
      view.blocks.map((block) => block.decorations?.map(({ from, to }) => [from, to])),
    ).toEqual([[[4, 9]], [[0, 9]]]);
  });

  test("the placeholder is on the empty line the caret is in, and only when asked for", () => {
    const { session, view } = reader("\n", { placeholder: "Write something" });
    const shown = () =>
      view.blocks.map((block) => block.decorations?.map((piece) => piece.attrs.text)[0] ?? null);
    expect(shown()).toEqual(["Write something"]);
    expect(view.type("#").patches).toHaveLength(1);
    expect(shown()).toEqual([null]);
    view.type(" ");
    expect(shown()).toEqual(["Heading 1", null]);
    view.type("T");
    view.send({ type: "split" });
    expect(shown()).toEqual([null, "Write something", null]);
    inStep(session, view);
    session.setEditable(false);
    expect(reader("\n").view.blocks[0]!.decorations).toBeUndefined();
  });
});

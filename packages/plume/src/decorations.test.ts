import { expect, test } from "bun:test";

import { Fragment } from "prosemirror-model";
import type { Node as PMNode } from "prosemirror-model";

import { expectInStep, find, open } from "../test/open";

function matched(view: ReturnType<typeof open>["view"]) {
  return view.blocks.flatMap((block) =>
    (block.decorations ?? []).map((piece) => block.text.slice(piece.from, piece.to)),
  );
}

test("a find match stays on its word as text is typed before it and a block splits", () => {
  const { session, view, caret } = open("one two\n");
  session.setDecorations("find", find(session, "two"));
  expect(matched(view)).toEqual(["two"]);
  caret(0, 0);
  expect(view.type("zero ").patches).toEqual([]);
  caret(0, 0);
  view.send({ type: "split" });
  expect(view.blocks.map((block) => block.text)).toEqual(["", "zero one two"]);
  expect(matched(view)).toEqual(["two"]);
  expectInStep(session, view);
});

test("a change elsewhere, even one replacing the whole document, leaves a decorated block alone", () => {
  const { session, view, caret } = open("one\n\ntwo\n");
  session.setDecorations("find", find(session, "two"));
  const decorated = session.blocks[1]!;
  const { doc } = session.state;
  // How a Yjs binding applies a remote change: every node replaced, the unchanged ones by
  // the same objects.
  const first = doc.type.schema.nodes.paragraph!.create(null, doc.type.schema.text("ONE"));
  const remote = session.transact(
    session.state.tr.replaceWith(0, doc.content.size, doc.content.replaceChild(0, first)),
  );
  expect(remote.patches.map((patch) => patch.type === "update" && patch.block.text)).toEqual([
    "ONE",
  ]);
  expect(session.blocks[1]).toBe(decorated);
  caret(0, 3);
  expect(view.type("!").patches).toEqual([]);
  expect(matched(view)).toEqual(["two"]);
  expectInStep(session, view);
});

test("a decoration across two blocks is cut in two and joins when the blocks do", () => {
  const { session, view, caret } = open("one\n\ntwo\n");
  // "ne" in the first paragraph to "tw" in the second.
  session.setDecorations("threads", [{ id: "t", type: "comment", from: 2, to: 8 }]);
  expect(view.blocks.map((block) => block.decorations?.map(({ from, to }) => [from, to]))).toEqual([
    [[1, 3]],
    [[0, 2]],
  ]);
  caret(1, 0);
  view.send({ type: "delete", direction: "backward", unit: "character" });
  expect(view.blocks).toHaveLength(1);
  expect(matched(view)).toEqual(["netw"]);
  expectInStep(session, view);
});

// A binding gives back the very nodes that did not change; a page from JSON has none of them.
test("marked words stay on their text whether a replaced page shares its nodes or not", () => {
  const before = "one two\n\n- a b\n  - c d\n- e f\n\nx 😀 y\n";
  const words = "two a b c d e f x 😀 y".split(" ");
  const pages: [string, string][] = [
    [before.replace("one", "ONE"), "two a b c d e f x 😀 y"],
    [before.replace("c d", "c DD"), "two a b c DD e f x 😀 y"],
    [before.replace("x 😀 y", "x 😁 y"), "two a b c d e f x 😁 y"],
    [before.replace("one two\n\n", ""), "a b c d e f x 😀 y"],
    [`${before}\nlast\n`, "two a b c d e f x 😀 y"],
    [before.replace("- e f\n", ""), "two a b c d x 😀 y"],
  ];
  for (const [after, kept] of pages) {
    for (const sharing of [true, false]) {
      const { session, view } = open(before);
      const { doc, tr, schema } = session.state;
      session.setDecorations(
        "words",
        words.flatMap((word) => {
          const [first] = find(session, word).filter(({ from }) => from > 4);
          return [{ ...first!, id: word }];
        }),
      );
      const next = open(after).session.state.doc;
      const shared = (old: PMNode, node: PMNode): PMNode => {
        if (old.eq(node)) return sharing ? old : schema.nodeFromJSON(node.toJSON());
        const children: PMNode[] = [];
        const more = node.childCount - old.childCount;
        node.forEach((child, _offset, index) => {
          const same = [old.maybeChild(index), old.maybeChild(index - more)].find((each) =>
            each?.eq(child),
          );
          const like = same ?? old.maybeChild(index);
          children.push(like && !child.isText ? shared(like, child) : child);
        });
        return node.isText ? node : node.copy(Fragment.from(children));
      };
      session.transact(tr.replaceWith(0, doc.content.size, shared(doc, next).content));
      expectInStep(session, view);
      expect({ after, sharing, words: matched(view).join(" ") }).toEqual({
        after,
        sharing,
        words: kept,
      });
    }
  }
});

test("a decoration between two lines moves with the edge it is drawn at, however deep the lists are", () => {
  const text = "- one\n  - two\n    - three\n\n  > four\n- five\n\n---\n\n- six\n";
  const { size } = open(text).session.state.doc.content;
  const shown = ({ blocks }: ReturnType<typeof open>["view"]) =>
    blocks.map((block) => [
      block.text,
      (block.decorations ?? []).map(({ id, from, to }) => [id, from, to]),
    ]);
  for (const word of ["one", "two", "three", "four", "five", "six"]) {
    const { session, view } = open(text);
    const all = Array.from({ length: size + 1 }, (_, at) => ({
      id: `${at}`,
      type: "caret",
      from: at,
      to: at,
    }));
    session.setDecorations("carets", all);
    const { to } = find(session, word)[0]!;
    session.transact(session.state.tr.delete(to - 1, to));
    expectInStep(session, view);
    const fresh = open(text);
    fresh.session.transact(fresh.session.state.tr.delete(to - 1, to));
    fresh.session.setDecorations(
      "carets",
      all.map((spec) => {
        const at = spec.from < to ? spec.from : spec.from - 1;
        return { ...spec, from: at, to: at };
      }),
    );
    expect(shown(view)).toEqual(shown(fresh.view));
  }
});

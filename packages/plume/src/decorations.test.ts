import { expect, test } from "bun:test";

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

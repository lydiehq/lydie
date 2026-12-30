import { expect, test } from "bun:test";

import { Fragment, Slice } from "prosemirror-model";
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

// Drawn again only where something may have moved, it must be what drawing all of it from the start gives.
test("what is drawn after any change, of many steps too, is what is drawn anew", () => {
  let seed = 11;
  const any = (below: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % below;
  };
  const pick = (doc: PMNode) => {
    const holders: { node: PMNode; pos: number }[] = [];
    doc.descendants((node, pos) => {
      if (!node.isTextblock && node.childCount) holders.push({ node, pos });
    });
    return holders[any(holders.length)]!;
  };
  // Its last line in other words, and every other node the object it was.
  const again = (node: PMNode): PMNode => {
    if (node.isTextblock) return node.copy(Fragment.from(node.type.schema.text(`new ${any(9)}`)));
    const { lastChild } = node;
    return lastChild
      ? node.copy(node.content.replaceChild(node.childCount - 1, again(lastChild)))
      : node;
  };
  const texts = [
    "- one\n  - two\n    - three\n    - four\n  - five\n- six\n",
    "one\n\n- two\n- three\n\n> four\n>\n> five\n\nsix\n",
    "> - one two\n> - three\n>   - four\n\nfive\n",
  ];
  const shown = ({ session }: ReturnType<typeof open>) =>
    session.blocks.map(({ text, decorations }) => [
      text,
      (decorations ?? []).map(({ id, from, to }) => `${id} ${from}-${to}`).sort(),
    ]);
  for (let round = 0; round < 1500; round++) {
    const made = open(texts[round % texts.length]!);
    const { session, view } = made;
    for (let change = 0; change < 3; change++) {
      const { size } = session.state.doc.content;
      session.setDecorations(
        "some",
        Array.from({ length: 5 }, (_, id) => {
          const from = any(size + 1);
          const to = any(2) ? from : any(size + 1);
          return { id: `${id}`, type: "some", from: Math.min(from, to), to: Math.max(from, to) };
        }),
      );
      const { tr } = session.state;
      for (let step = 1 + any(4); step > 0; step--) {
        const from = any(tr.doc.content.size + 1);
        const to = Math.min(tr.doc.content.size, from + any(6));
        try {
          if (any(3) === 0) tr.insertText("xy", from);
          else if (any(2)) tr.delete(from, to);
          else {
            // As a shared page shows someone else's change: all that is in a list, with one line of it new.
            const { node, pos } = pick(tr.doc);
            const line = any(node.childCount);
            const same = node.content.content.map((child, index) =>
              index === line ? again(child) : child,
            );
            tr.replace(pos + 1, pos + node.nodeSize - 1, new Slice(Fragment.from(same), 0, 0));
          }
        } catch {
          // No place for it there.
        }
      }
      session.transact(tr);
      expectInStep(session, view);
      const now = session.decorations.get("some") ?? [];
      const drawn = shown(made);
      session.setDecorations("some", []);
      session.setDecorations(
        "some",
        now.map((spec) => ({ ...spec })),
      );
      expect(drawn, `round ${round}, change ${change}`).toEqual(shown(made));
    }
  }
});

test("what lay in a list that is put in again is drawn where the step takes it", () => {
  for (const line of ["one", "two", "three", "four"]) {
    const { session } = open("- one\n- two\n- three\n- four\n");
    const { from } = find(session, line)[0]!;
    session.setDecorations("carets", [{ id: "caret", type: "caret", from, to: from }]);
    const { doc, schema } = session.state;
    const list = doc.firstChild!;
    const items = list.content.content.slice();
    const last = items[3]!;
    items[3] = last.copy(Fragment.from(last.firstChild!.copy(Fragment.from(schema.text("new")))));
    // As a plugin adds it, which says nothing of where it comes from.
    const plugin = session.state.tr.replace(
      1,
      list.nodeSize - 1,
      new Slice(Fragment.from(items), 0, 0),
    );
    (session as unknown as { apply(tr: typeof plugin): void }).apply(plugin);
    session.batch(() => {});
    const drawn = session.blocks.map(({ decorations }) => decorations?.length ?? 0);
    expect(drawn, line).toEqual([1, 0, 0, 0]);
  }
});

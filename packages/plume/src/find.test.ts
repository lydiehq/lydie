import { describe, expect, test } from "bun:test";

import { parse } from "../test/markdown";
import { open, preset } from "../test/open";
import { testSchema as schema } from "../test/schema";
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
});

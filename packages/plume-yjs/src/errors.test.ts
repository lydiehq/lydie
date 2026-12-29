import { afterEach, expect, spyOn, test } from "bun:test";

import { standardPreset, standardSchema } from "@lydie/plume";
import * as Y from "yjs";

import { collaborate } from "./index";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const CONFIG = {
  ...standardPreset(standardSchema, { mac: true }),
  schema: standardSchema,
  mac: true,
};

const element = (name: string, ...children: (Y.XmlElement | Y.XmlText)[]) => {
  const made = new Y.XmlElement(name);
  made.insert(0, children);
  return made;
};
const line = (...texts: string[]) =>
  element("paragraph", ...texts.map((text) => new Y.XmlText(text)));

function shared(...blocks: Y.XmlElement[]) {
  const theirs = new Y.Doc();
  const page = theirs.getXmlFragment("default");
  page.insert(0, blocks);
  const mine = new Y.Doc();
  Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs));
  mine.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "theirs") Y.applyUpdate(theirs, update, "mine");
  });
  theirs.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "mine") Y.applyUpdate(mine, update, "theirs");
  });
  const { session, binding } = collaborate(CONFIG, mine.getXmlFragment("default"), { onFit() {} });
  cleanups.push(() => binding.destroy());
  session.snapshot();
  const caretIn = (text: string, offset: number) => {
    const at = { block: session.blocks.find((block) => block.text === text)!.key, offset };
    session.dispatch({ type: "select", anchor: at, head: at });
  };
  const type = (text: string) => {
    const { head } = session.snapshot().selection!;
    session.dispatch({ type: "edit", from: head, to: head, text, applied: false });
  };
  const texts = () => session.snapshot().blocks.map(({ text }) => text);
  const opened = () => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(theirs));
    return collaborate(CONFIG, copy.getXmlFragment("default"), { onFit() {} }).session.state.doc;
  };
  return { page, mine, session, binding, caretIn, type, texts, opened };
}

const textOf = (block: unknown) => (block as Y.XmlElement).get(0) as Y.XmlText;

test("a caret in the line shown in emptied containers is no obstacle to someone else's change", () => {
  const { page, session, caretIn, type, texts, opened } = shared(
    element("blockquote", element("blockquote", line("one"))),
    line("end"),
  );
  const inner = (page.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
  inner.delete(0, 1);
  caretIn("", 0);
  textOf(page.get(1)).insert(3, "!");
  expect(texts()).toEqual(["", "end!"]);
  type("a");
  textOf(page.get(1)).insert(4, "!");
  expect(texts()).toEqual(["a", "end!!"]);
  expect(session.state.doc.toJSON()).toEqual(opened().toJSON());
});

test("the line shown in an emptied quote selected as a block is no obstacle to someone else's change", () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => said.mockRestore());
  const { page, session, opened } = shared(element("blockquote", line("one")), line("end"));
  (page.get(0) as Y.XmlElement).delete(0, 1);
  // The first this person writes: a place counted back from it is below zero.
  page.insert(1, [line("new")]);
  const at = { block: session.blocks[0]!.key, offset: 0 };
  session.dispatch({ type: "select", anchor: at, head: at, blocks: true });
  textOf(page.get(2)).insert(0, "!");
  expect(said.mock.calls).toEqual([]);
  expect(session.state.doc.toJSON()).toEqual(opened().toJSON());
});

// Everything the binding does in a change looks up what is mapped: the lookup throws at the first, the second,
// ... time, until a change is through without it.
test.each(["once", "from there on"])(
  "an error %s in the middle of a change loses nothing",
  (how) => {
    const said = spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => said.mockRestore());
    type Shared = ReturnType<typeof shared>;
    const ACTS: Record<string, (made: Shared) => void> = {
      "a letter": ({ type }) => type("M"),
      Return: ({ session }) => session.dispatch({ type: "split" }),
      "someone's change": ({ page }) => textOf(page.get(1)).insert(3, "T"),
      "someone's new line": ({ page }) => page.insert(1, [line("T")]),
      undo: ({ session }) => session.dispatch({ type: "key", key: "Mod-z" }),
    };
    for (const [name, act] of Object.entries(ACTS)) {
      for (let nth = 1, isOver = false; !isOver; nth++) {
        const made = shared(element("blockquote", line("one", "two"), line("b")), line("end"));
        const { page, binding, caretIn, type, session, opened } = made;
        caretIn("onetwo", 2);
        type("m");
        const { mapping } = binding;
        let left = nth;
        mapping.get = (key) => {
          left--;
          if (left === 0 || (left < 0 && how !== "once")) throw new Error("planted");
          return Map.prototype.get.call(mapping, key);
        };
        const what = `${name}, ${nth}`;
        try {
          act(made);
        } catch (error) {
          // A command may say so to whoever gave it.
          if (!String(error).includes("planted")) throw error;
        }
        delete (mapping as { get?: unknown }).get;
        isOver = left > 0;
        const last = page.get(page.length - 1);
        textOf(last).insert(0, "U");
        type("N");
        const all = page.toString();
        expect(all, what).toContain("N");
        expect(all, what).toContain(name === "someone's change" ? "UendT" : "Uend");
        if (name === "someone's new line") expect(all, what).toContain("<paragraph>T");
        expect(session.state.doc.toJSON(), what).toEqual(opened().toJSON());
        for (const undo of cleanups.splice(1)) undo();
        expect(nth).toBeLessThan(500);
      }
    }
    expect(said).toHaveBeenCalled();
  },
);

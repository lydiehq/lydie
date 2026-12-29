import { afterEach, expect, spyOn, test } from "bun:test";

import { standardPreset, standardSchema } from "@lydie/plume";
import * as Y from "yjs";

import type { Fit } from "./binding";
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
  const told: Fit[] = [];
  const { session, binding } = collaborate(CONFIG, mine.getXmlFragment("default"), {
    // As the host does.
    onFit(fit) {
      told.push(fit);
      session.setEditable(fit.fits);
    },
  });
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
  return { page, mine, told, session, binding, caretIn, type, texts, opened };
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

test("a page that cannot be read after someone's change is locked until it can be", () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => said.mockRestore());
  const CHANGES: Record<string, (page: Y.XmlFragment) => void> = {
    "a letter": (page) => textOf(page.get(1)).insert(3, "T"),
    "a new line": (page) => page.insert(1, [line("T")]),
  };
  const BREAKS: Record<string, (made: ReturnType<typeof shared>) => () => void> = {
    "every read": ({ binding: { mapping } }) => {
      mapping.get = () => {
        throw new Error("planted");
      };
      return () => delete (mapping as { get?: unknown }).get;
    },
    "showing it": ({ session }) => {
      session.transact = () => {
        throw new Error("planted");
      };
      return () => delete (session as { transact?: unknown }).transact;
    },
  };
  for (const [name, change] of Object.entries(CHANGES))
    for (const [broken, plant] of Object.entries(BREAKS)) {
      const what = `${name}, ${broken}`;
      const made = shared(element("blockquote", line("one")), line("end"));
      const { page, mine, told, session, caretIn, type, opened } = made;
      caretIn("one", 1);
      type("m");
      const mend = plant(made);
      change(page);
      const theirs = page.toString();
      expect(theirs, what).toContain("T");
      expect(session.editable, what).toBe(false);
      expect(told.at(-1), what).toEqual({ fits: false, reason: "the page could not be shown" });
      type("N");
      mend();
      type("N");
      expect(page.toString(), what).toBe(theirs);
      expect(mine.getXmlFragment("default").toString(), what).toBe(theirs);

      // The next change shows all of it.
      textOf(page.get(page.length - 1)).insert(0, "U");
      expect(session.editable, what).toBe(true);
      expect(session.state.doc.toJSON(), what).toEqual(opened().toJSON());
      type("N");
      expect(page.toString(), what).toContain("omNne");
      expect(page.toString(), what).toContain("U");
      expect(session.state.doc.toJSON(), what).toEqual(opened().toJSON());
    }
});

test("a caret in a deep list does not hold the engine up when its line goes", () => {
  let list = element("bulletList", element("listItem", line("mine")));
  for (let level = 1; level < 12; level++)
    list = element("bulletList", element("listItem", line(`level ${level}`), list));
  const { page, session, caretIn, opened } = shared(list, line("end"));
  caretIn("mine", 2);
  let holder = page.get(0) as Y.XmlElement;
  while (holder.toString().includes("<bulletlist>"))
    holder = holder.get(holder.length - 1) as Y.XmlElement;
  const start = performance.now();
  holder.delete(0, holder.length);
  expect(performance.now() - start).toBeLessThan(1000);
  expect(session.state.doc.toJSON()).toEqual(opened().toJSON());
}, 120_000);

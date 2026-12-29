// What is drawn over the text of a shared page: other people's carets, and what a host marks.
import { afterEach, expect, test } from "bun:test";

import { standardPreset } from "@lydie/plume";
import { testSchema as schema } from "@lydie/plume/testing/schema";
import * as Y from "yjs";

import { collaborate } from "./index";
import type { AwarenessLike } from "./index";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const element = (name: string, ...children: (Y.XmlElement | string)[]) => {
  const made = new Y.XmlElement(name);
  made.insert(
    0,
    children.map((child) => (typeof child === "string" ? new Y.XmlText(child) : child)),
  );
  return made;
};
const WORDS = ["one", "two", "three", "four"];

function shared(anaIn: string) {
  const doc = new Y.Doc();
  const page = doc.getXmlFragment("default");
  const lines = WORDS.map((word) => element("paragraph", word));
  page.insert(0, [
    element("bulletList", ...lines.map((line) => element("listItem", line))),
    element("paragraph", "end"),
  ]);
  const text = lines[WORDS.indexOf(anaIn)]!.get(0) as unknown as Y.XmlText;
  const place = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 2, -1));
  const awareness: AwarenessLike = {
    clientID: doc.clientID,
    getStates: () =>
      new Map([[77, { user: { name: "Ana" }, cursor: { anchor: place, head: place } }]]),
    getLocalState: () => ({}),
    setLocalState() {},
    setLocalStateField() {},
    on() {},
    off() {},
  };
  const config = { ...standardPreset(schema, { mac: true }), schema, mac: true };
  const { session, binding } = collaborate(config, page, { onFit() {}, awareness, carets: true });
  cleanups.push(() => binding.destroy());
  const drawn = () =>
    session.blocks.flatMap(({ text, decorations }) =>
      (decorations ?? []).map(({ group, from, to }) => `${group} ${text}|${from}-${to}`),
    );
  const caretAfter = (word: string) => {
    const block = session.blocks.find((each) => each.text === word)!;
    const point = { block: block.key, offset: word.length };
    session.dispatch({ type: "select", anchor: point, head: point });
    binding.undoManager.stopCapturing();
  };
  return {
    session,
    drawn,
    caretAfter,
    key: (key: string) => session.dispatch({ type: "key", key }),
  };
}

test("undo and redo leave what is drawn on the lines it was on", () => {
  for (const anaIn of WORDS)
    for (const keyed of ["Enter", "Backspace", "Tab"]) {
      const { session, drawn, caretAfter, key } = shared(anaIn);
      const places: number[] = [];
      session.state.doc.descendants((node, pos) => {
        if (node.isText && ["one", "four"].includes(node.text!)) places.push(pos);
      });
      session.setDecorations(
        "comments",
        places.map((from) => ({ id: `${from}`, type: "comment", from, to: from + 3 })),
      );
      const before = drawn().sort();
      expect(before).toEqual(["comments four|0-3", "comments one|0-3", `presence ${anaIn}|2-2`]);
      caretAfter("two");
      key(keyed);
      key("Mod-z");
      const what = `${anaIn}, ${keyed}`;
      expect(drawn().sort(), what).toEqual(before);
      key("Mod-Shift-z");
      key("Mod-z");
      expect(drawn().sort(), what).toEqual(before);
    }
});

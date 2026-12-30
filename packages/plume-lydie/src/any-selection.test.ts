// The keys that edit, over every selection between two places of a page, whatever is in it: text from one block
// into another, whole blocks, and text up to and from what holds none.
import { expect, test } from "bun:test";

import type { Intent } from "@lydie/plume";

import { expectInStep, open } from "../test/open";

const PAGES = {
  "lists in lists": "- one\n\n  two\n- three\n  - four\n    - five\n\n  six\n- seven\n\nend\n",
  "a list with other blocks in it, before an image":
    "- one\n\n  ```\n  code\n  ```\n- # two\n  1. three\n\n![[a.png]]\n",
  tasks: "- [ ] one\n\n  > two\n- [x] three\n  - [ ] four\n\n---\n",
  "quotes and callouts":
    "> one\n>\n> - two\n>\n> ---\n\n> [!note]- Title\n> three\n>\n> - four\n\n---\n\nend\n",
  "a table": "- one\n\n| a | b |\n| --- | --- |\n| c | d |\n\n- two\n",
  "nothing but a list": "- \n- \n  - \n",
};
type Loose = Intent extends infer Own ? (Own extends Intent ? Omit<Own, "rev"> : never) : never;
const ACTS: Record<string, Loose> = {
  Return: { type: "split" },
  "a line break": { type: "lineBreak" },
  Backspace: { type: "delete", direction: "backward", unit: "character" },
  Delete: { type: "delete", direction: "forward", unit: "character" },
  Tab: { type: "key", key: "Tab" },
  "Shift-Tab": { type: "key", key: "Shift-Tab" },
  "Mod-d": { type: "key", key: "Mod-d" },
  "a numbered list": { type: "command", name: "orderedList" },
  text: { type: "paste", text: "x\ny" },
};

test.each(Object.entries(PAGES))(
  "%s",
  (_name, text) => {
    const { view: whole } = open(text);
    const places = whole.blocks.flatMap((block, index) => {
      const end = block.kind === "text" ? block.text.length : 1;
      return [...new Set([0, Math.min(1, end), end])].map((offset) => [index, offset] as const);
    });
    const wrong: string[] = [];
    for (const [name, act] of Object.entries(ACTS))
      for (const [a, from] of places)
        for (const [b, to] of places)
          for (const blocks of [false, true]) {
            if (blocks && (from !== 0 || to !== 0)) continue;
            const { session, view, at } = open(text);
            const what = `${name} over ${blocks ? "blocks" : "text"} ${a}:${from} to ${b}:${to}`;
            try {
              view.send({
                type: "select",
                anchor: at(a, from),
                head: at(b, to),
                ...(blocks ? { blocks: true as const } : {}),
              });
              view.send(act);
              // And Return where that leaves the caret, and what it did taken back.
              view.send({ type: "split" });
              expectInStep(session, view);
            } catch (error) {
              wrong.push(`${what}: ${String(error).split("\n")[0]}`);
            }
          }
    expect(wrong.slice(0, 12)).toEqual([]);
  },
  60_000,
);

import { expect, test } from "bun:test";

import { serialize } from "@lydie/markdown";

import { expectInStep, open } from "../../test/open";

// Expected values are what TipTap's commands do.
const cases: [string, string, [block: number, offset: number], string, unknown, string][] = [
  [
    "joins the list before and after",
    "- a\n\nb\n\n- c\n",
    [1, 0],
    "bulletList",
    null,
    "- a\n- b\n- c\n",
  ],
  [
    "turns nested lists into to-dos too",
    "- a\n  - b\n",
    [0, 0],
    "taskList",
    null,
    "- [ ] a\n  - [ ] b\n",
  ],
  [
    "takes a list item out as a heading",
    "- a\n- b\n",
    [0, 0],
    "heading",
    { level: 2 },
    "## a\n\n- b\n",
  ],
  ["takes a list item out as code", "- a\n", [0, 0], "codeBlock", null, "```\na\n```\n"],
  [
    "puts a divider above the line it starts",
    "a\n\nb\n",
    [1, 0],
    "horizontalRule",
    null,
    "a\n\n---\n\nb\n",
  ],
];

for (const [name, before, caret, command, args, after] of cases) {
  test(`${command} ${name}`, () => {
    const { session, view, caret: put } = open(before);
    put(...caret);
    view.send({ type: "command", name: command, args });
    expect(serialize(session.state.doc).trim()).toBe(after.trim());
    expectInStep(session, view);
  });
}

test("a quote covering the selection comes off; one that covers part of it is wrapped", () => {
  const { session, view, at } = open("> a\n\nb\n");
  view.send({ type: "select", anchor: at(0, 0), head: at(1, 1) });
  view.send({ type: "command", name: "blockquote" });
  expect(serialize(session.state.doc).trim()).toBe("> > a\n>\n> b");
  view.send({ type: "command", name: "blockquote" });
  expect(serialize(session.state.doc).trim()).toBe("> a\n\nb");
});

test("a wiki link names the heading it goes to, and an embed stored whole is still an image", () => {
  const { session, view } = open("[[Page#Part]] [[#Here]]\n\n![[pic.png|300]]\n");
  const label = (index: number) => view.blocks[0]!.atoms[index]!.view;
  expect([label(0), label(1)]).toMatchObject([{ text: "Page > Part" }, { text: "Here" }]);
  const pos = session.state.doc.firstChild!.nodeSize;
  const whole = { target: "pic.png|300", heading: null, blockId: null, alias: null };
  session.transact(session.state.tr.setNodeMarkup(pos, undefined, whole));
  expect(view.blocks[1]).toMatchObject({ view: { kind: "image", src: "pic.png" } });
});

import { expect, test } from "bun:test";

import { toggleMark } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { Schema } from "prosemirror-model";
import type { MarkSpec, Node as PMNode } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import type { Command, Transaction } from "prosemirror-state";
import { Step } from "prosemirror-transform";

import { switchMark } from "./commands/insert";

const schemaWith = (code: MarkSpec) =>
  new Schema({
    nodes: {
      doc: { content: "block+" },
      line: { group: "block", content: "inline*" },
      listing: { group: "block", content: "text*", marks: "", code: true },
      quote: { group: "block", content: "block+" },
      rule: { group: "block" },
      text: { group: "inline" },
      image: { group: "inline", inline: true },
      formula: { group: "inline", inline: true, content: "text*", marks: "" },
    },
    marks: { bold: {}, italic: {}, code, color: { attrs: { value: { default: "y" } } } },
  });

let seed = 7;
const random = (below: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return Math.floor((seed / 0x80000000) * below);
};
function randomPage(schema: Schema): PMNode {
  const often = [0, 3, 9][random(3)]!;
  const marks = () =>
    ["bold", "italic", "code", "color"]
      .flatMap((name) =>
        random(10) < often
          ? [schema.mark(name, name === "color" && random(2) ? { value: "r" } : null)]
          : [],
      )
      .reduce((set, mark) => mark.addToSet(set), schema.text("x").marks);
  const inline = () => {
    if (random(6) === 0) return schema.node("image", null, undefined, marks());
    return schema.text([" ", "ab", " cd "][random(3)]!, marks());
  };
  const some = <T>(least: number, most: number, make: () => T) =>
    Array.from({ length: least + random(most) }, make);
  const block = (depth: number): PMNode => {
    const kind = random(8);
    if (kind === 0) return schema.node("listing", null, [schema.text("zz")]);
    if (kind === 1 && depth < 3)
      return schema.node(
        "quote",
        null,
        some(1, 3, () => block(depth + 1)),
      );
    return kind === 2 ? schema.node("rule") : schema.node("line", null, some(0, 4, inline));
  };
  return schema.node(
    "doc",
    null,
    some(1, 4, () => block(0)),
  );
}

function run(state: EditorState, command: Command) {
  const made: Transaction[] = [];
  const done = command(state, (tr) => void made.push(tr));
  return { done, state: made[0] ? state.apply(made[0]) : state, tr: made[0] };
}

test("a mark is set and taken off as ProseMirror does it, in one step, and so are undo and redo", () => {
  let fewer = 0;
  for (const code of [{ excludes: "_" }, { excludes: "bold" }, {}]) {
    const schema = schemaWith(code);
    for (let round = 0; round < 6000; round++) {
      const doc = randomPage(schema);
      const at = () => doc.resolve(random(doc.content.size + 1));
      const selection = TextSelection.between(at(), at());
      const start = EditorState.create({ doc, selection, plugins: [history()] });
      const type = schema.marks[["bold", "code", "color"][random(3)]!]!;
      const options = { removeWhenPresent: false, includeWhitespace: true };
      const theirs = run(start, toggleMark(type, null, options));
      const ours = run(start, switchMark(type));
      expect(ours.done).toBe(theirs.done);
      expect(ours.state.doc.eq(theirs.state.doc)).toBe(true);
      expect(ours.state.selection.eq(theirs.state.selection)).toBe(true);
      for (const step of selection.empty ? [] : (ours.tr?.steps ?? [])) {
        const read = Step.fromJSON(schema, JSON.parse(JSON.stringify(step)));
        expect(read.apply(doc).doc!.eq(ours.state.doc)).toBe(true);
      }
      const undone = run(ours.state, undo).state;
      expect(undone.doc.eq(doc)).toBe(true);
      expect(run(undone, redo).state.doc.eq(ours.state.doc)).toBe(true);
      if (theirs.tr && theirs.tr.steps.length > 1) {
        // None where theirs change nothing.
        expect(ours.tr!.steps.length).toBe(theirs.state.doc.eq(doc) ? 0 : 1);
        fewer++;
      }
    }
  }
  expect(fewer).toBeGreaterThan(2000);
});

test("undo leaves alone what someone put in since, wherever it is", () => {
  const schema = schemaWith({});
  for (let round = 0; round < 6000; round++) {
    const doc = randomPage(schema);
    const at = () => doc.resolve(random(doc.content.size + 1));
    const selection = TextSelection.between(at(), at());
    const start = EditorState.create({ doc, selection, plugins: [history()] });
    const type = schema.marks.bold!;
    const isBold = random(2) === 0;
    const own = [schema.text("theirs", isBold ? [type.create()] : [])];
    const states = [
      run(start, toggleMark(type, null, { removeWhenPresent: false, includeWhitespace: true })),
      run(start, switchMark(type)),
    ].map(({ state }) => {
      let pos = 0;
      state.doc.forEach((_node, offset, index) => {
        if (index === round % state.doc.childCount) pos = offset;
      });
      const put = state.tr
        .insert(pos, schema.node("line", null, own))
        .setMeta("addToHistory", false);
      return run(state.apply(put), undo).state;
    });
    expect(states[1]!.doc.eq(states[0]!.doc)).toBe(true);
    let marks = -1;
    states[1]!.doc.descendants((node) => {
      if (node.isText && node.text === "theirs") marks = node.marks.length;
    });
    expect(marks).toBe(isBold ? 1 : 0);
  }
});

test.each(["", "x"])("bold goes on and off a line with the formula %j in it", (latex) => {
  const schema = schemaWith({});
  const bold = [schema.mark("bold")];
  const line = (text: typeof bold, formula: typeof bold) =>
    schema.node("doc", null, [
      schema.node("line", null, [
        schema.text("a ", text),
        schema.node("formula", null, latex ? [schema.text(latex)] : [], formula),
        schema.text(" b", text),
      ]),
    ]);
  const switched = (doc: PMNode) => {
    const selection = TextSelection.create(doc, 1, doc.content.size - 1);
    const start = EditorState.create({ doc, selection, plugins: [history()] });
    const { state } = run(start, switchMark(schema.marks.bold!));
    expect(run(state, undo).state.doc.eq(doc)).toBe(true);
    return state.doc;
  };
  expect(switched(line([], [])).eq(line(bold, []))).toBe(true);
  expect(switched(line(bold, [])).eq(line([], []))).toBe(true);
  expect(switched(line(bold, bold)).eq(line([], []))).toBe(true);
});

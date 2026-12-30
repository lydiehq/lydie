// A collaborator's change: a few steps that apply to the document one after the other.
import type { Node } from "prosemirror-model";

import { attributeValue } from "./attributes";
import type { Plume } from "./plume";
import type { Random } from "./random";
import type { Json } from "./runner";

// The place itself, or the one before the character it is in the middle of.
export function wholePlace(doc: Node, pos: number): number {
  const { nodeBefore, nodeAfter } = doc.resolve(pos);
  const cut = /[\ud800-\udbff]$/.test(nodeBefore?.text ?? "");
  return cut && /^[\udc00-\udfff]/.test(nodeAfter?.text ?? "") ? pos - 1 : pos;
}

// `whole`: as an editor would, so that no character is cut in two and the document fits its schema.
export function randomSteps(
  random: Random,
  doc: Node,
  transform: Plume["transform"],
  whole = false,
): Json[] {
  const tr = new transform.Transform(doc as never);
  const count = 1 + random.int(3);
  for (let i = 0; i < count; i++) {
    const { size } = tr.doc.content;
    const placed = (pos: number) => (whole ? wholePlace(tr.doc as never, pos) : pos);
    const at = () => placed(random.int(size + 1));
    const from = at();
    const to = random.chance(0.6) ? placed(Math.min(size, from + random.int(6))) : at();
    const [a, b] = from < to ? [from, to] : [to, from];
    try {
      random.pick([
        () => tr.delete(a, b),
        () => tr.insert(a, tr.doc.type.schema.text(random.pick(["x", "far off", "😀", "e\u0301"]))),
        () => tr.insert(a, tr.doc.type.schema.text("elsewhere ")),
        () => tr.replace(a, a, tr.doc.slice(b, at())),
        () => tr.replaceWith(a, b, tr.doc.slice(Math.min(at(), a), a).content),
        () => {
          const types = Object.values(tr.doc.type.schema.marks);
          const mark = random.pick(types).create();
          return random.chance(0.5) ? tr.addMark(a, b, mark) : tr.removeMark(a, b, mark.type);
        },
        () => {
          const node = tr.doc.nodeAt(a);
          const name = random.pick(Object.keys(node!.attrs));
          if (!name) throw new RangeError("No attributes");
          const value = attributeValue(random, name);
          // Nobody takes an image's address away, and web editors show another page than they write then.
          if (name === "src" && value === null) throw new RangeError("An image without an address");
          return tr.setNodeAttribute(a, name, value);
        },
        () => tr.split(a),
        () => tr.join(a),
        // The whole document at once, as a binding to Yjs sends it.
        () => {
          const next = new transform.Transform(tr.doc).delete(a, b).doc;
          return tr.replaceWith(0, size, next.content);
        },
      ])();
    } catch {
      // It did not fit there; the steps before it stand.
    }
  }
  if (whole)
    try {
      tr.doc.check();
      // `join` in a text takes a unit from either side.
      if (/\\ud[89a-f]/.test(JSON.stringify(tr.doc.toJSON()))) return [];
    } catch {
      return [];
    }
  return tr.steps.map((step) => step.toJSON() as Json);
}

// Marks that may lie over each other put on, and one taken off again.
export function commentSteps(random: Random, doc: Node, whole = false): Json[] {
  if (!doc.type.schema.marks.comment) return [];
  const { size } = doc.content;
  return Array.from({ length: 1 + random.int(2) }, (): Json => {
    const placed = (pos: number) => (whole ? wholePlace(doc, pos) : pos);
    const from = placed(random.int(size + 1));
    const mark = {
      type: "comment",
      attrs: { id: attributeValue(random, "id"), data: attributeValue(random, "data") },
    };
    return {
      stepType: random.chance(0.8) ? "addMark" : "removeMark",
      mark,
      from,
      to: placed(from + random.int(Math.min(size + 1 - from, random.pick([4, 40])))),
    };
  });
}

// A line put in before one that has text, by a split or with the end of what is pasted, and now and then a
// change to the one that stays.
export function prependSteps(random: Random, doc: Node): Json[] {
  const lines: { pos: number; node: Node }[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock && node.content.size) lines.push({ pos, node });
  });
  if (!lines.length) return [];
  const { pos, node } = random.pick(lines);
  const line = { type: node.type.name, attrs: node.attrs as Json };
  const words = random.chance(0.5) ? { content: [{ type: "text", text: "more" }] } : {};
  const first = { ...line, ...(random.chance(0.4) ? words : {}) };
  const slice = {
    content: [first, { ...line, ...(random.chance(0.3) ? words : {}) }] as Json[],
    openStart: 1,
    openEnd: 1,
  };
  const steps: Json[] = [{ stepType: "replace", from: pos + 1, to: pos + 1, slice }];
  const name = random.pick(Object.keys(node.attrs));
  if (name && random.chance(0.4)) {
    const value = attributeValue(random, name);
    if (!(name === "src" && value === null))
      steps.push({ stepType: "attr", pos: pos + sizeOf(first), attr: name, value });
  }
  return steps;
}

const sizeOf = (line: { content?: { text: string }[] }) =>
  2 + (line.content?.[0]!.text.length ?? 0);

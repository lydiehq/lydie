// A collaborator's change: a few steps that apply to the document one after the other.
import type { Node } from "prosemirror-model";

import { attributeValue } from "./attributes";
import type { Plume } from "./plume";
import type { Random } from "./random";
import type { Json } from "./runner";

export function randomSteps(random: Random, doc: Node, transform: Plume["transform"]): Json[] {
  const tr = new transform.Transform(doc as never);
  const count = 1 + random.int(3);
  for (let i = 0; i < count; i++) {
    const { size } = tr.doc.content;
    const at = () => random.int(size + 1);
    const from = at();
    const to = random.chance(0.6) ? Math.min(size, from + random.int(6)) : at();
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
          return tr.setNodeAttribute(a, name, attributeValue(random, name));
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
  return tr.steps.map((step) => step.toJSON() as Json);
}

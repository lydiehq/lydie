import { Fragment, Mark } from "prosemirror-model";
import type { MarkType, Node as PMNode, Schema } from "prosemirror-model";
import type { Transaction } from "prosemirror-state";
import { Step, StepResult } from "prosemirror-transform";
import type { Mappable } from "prosemirror-transform";

// Inline content side by side in one line, and what its marks lose and gain.
type Run = { from: number; to: number; remove: readonly Mark[]; add: readonly Mark[] };

const without = (marks: readonly Mark[], others: readonly Mark[]) =>
  marks.filter((mark) => !mark.isInSet(others));

const changed = (marks: readonly Mark[], { remove, add }: Run) =>
  add.reduce<readonly Mark[]>((set, mark) => mark.addToSet(set), without(marks, remove));

// ProseMirror has a step for each line, and each makes the document's list of blocks again: the square of the
// page. One over all of it would take in what someone puts between two lines before it is undone.
export class MarksStep extends Step {
  constructor(readonly runs: readonly Run[]) {
    super();
  }

  // As ProseMirror's own have them: what decorates a page asks for them.
  get from() {
    return this.runs[0]?.from ?? 0;
  }
  get to() {
    return this.runs.at(-1)?.to ?? 0;
  }

  override apply(doc: PMNode): StepResult {
    const { runs } = this;
    let next = 0;
    const visit = (parent: PMNode, start: number): PMNode => {
      const children: PMNode[] = [];
      let isChanged = false;
      let pos = start;
      for (const child of parent.content.content) {
        const end = pos + child.nodeSize;
        while (next < runs.length && runs[next]!.to <= pos) next++;
        const run = runs[next];
        if (!run || run.from >= end) children.push(child);
        else if (child.isText) {
          let at = pos;
          for (let index = next; index < runs.length && runs[index]!.from < end; index++) {
            const own = runs[index]!;
            const [from, to] = [Math.max(at, own.from), Math.min(end, own.to)];
            if (from > at) children.push(child.cut(at - pos, from - pos));
            children.push(child.cut(from - pos, to - pos).mark(changed(child.marks, own)));
            at = to;
          }
          if (at < end) children.push(child.cut(at - pos));
          isChanged = true;
        } else {
          const made = child.isInline
            ? child.mark(changed(child.marks, run))
            : visit(child, pos + 1);
          isChanged ||= made !== child;
          children.push(made);
        }
        pos = end;
      }
      return isChanged ? parent.copy(Fragment.fromArray(children)) : parent;
    };
    return StepResult.ok(visit(doc, 0));
  }

  override invert(doc: PMNode): Step {
    const runs: Run[] = [];
    const all = this.runs;
    let next = 0;
    // One walk for all of them: a search for each run is the square of the page again.
    doc.nodesBetween(this.from, this.to, (node, pos) => {
      const end = pos + node.nodeSize;
      while (next < all.length && all[next]!.to <= pos) next++;
      if (!node.isInline) return (all[next]?.from ?? end) < end;
      for (let index = next; index < all.length && all[index]!.from < end; index++) {
        const run = all[index]!;
        const after = changed(node.marks, run);
        push(runs, {
          from: Math.max(run.from, pos),
          to: Math.min(run.to, end),
          remove: without(after, node.marks),
          add: without(node.marks, after),
        });
      }
      return false;
    });
    return new MarksStep(runs);
  }

  override map(mapping: Mappable): Step | null {
    const runs = this.runs.flatMap((run) => {
      const [from, to] = [mapping.map(run.from, 1), mapping.map(run.to, -1)];
      return from < to ? [{ ...run, from, to }] : [];
    });
    return runs.length ? new MarksStep(runs) : null;
  }

  override toJSON() {
    const marks = (set: readonly Mark[]) => set.map((mark) => mark.toJSON() as unknown);
    const runs = this.runs.map(({ from, to, remove, add }) => ({
      from,
      to,
      remove: marks(remove),
      add: marks(add),
    }));
    return { stepType: "plumeMarks", runs };
  }

  static override fromJSON(schema: Schema, json: { runs: Record<keyof Run, unknown>[] }) {
    const marks = (set: unknown) => (set as object[]).map((mark) => Mark.fromJSON(schema, mark));
    return new MarksStep(
      json.runs.map(({ from, to, remove, add }) => ({
        from: Number(from),
        to: Number(to),
        remove: marks(remove),
        add: marks(add),
      })),
    );
  }
}
Step.jsonID("plumeMarks", MarksStep);

function push(runs: Run[], run: Run) {
  if (!run.remove.length && !run.add.length) return;
  const last = runs.at(-1);
  if (
    last?.to === run.from &&
    Mark.sameSet(last.add, run.add) &&
    Mark.sameSet(last.remove, run.remove)
  )
    last.to = run.to;
  else runs.push(run);
}

// `tr.addMark` or `tr.removeMark` over the ranges, which are in order. A formula, which holds text to edit, takes no
// mark, as in ProseMirror; one it has (it was put in bold text) goes with the text's.
export function setMark(
  tr: Transaction,
  ranges: readonly { from: number; to: number }[],
  type: MarkType,
  isOn: boolean,
): Transaction {
  const mark = type.create();
  const runs: Run[] = [];
  for (const { from, to } of ranges)
    tr.doc.nodesBetween(from, to, (node, pos, parent) => {
      if (!node.isInline || (isOn && !node.isAtom)) return;
      const { marks } = node;
      let after: readonly Mark[] = marks;
      if (!isOn) after = marks.filter((held) => held.type !== type);
      else if (!mark.isInSet(marks) && parent!.type.allowsMarkType(type))
        after = mark.addToSet(marks);
      push(runs, {
        from: Math.max(from, pos),
        to: Math.min(to, pos + node.nodeSize),
        remove: without(marks, after),
        add: without(after, marks),
      });
    });
  return runs.length ? tr.step(new MarksStep(runs)) : tr;
}

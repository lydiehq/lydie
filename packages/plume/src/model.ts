import type { Mark, Node as PMNode } from "prosemirror-model";

import { tierOf } from "./define";
import type { Definitions } from "./define";
import { LINE_BREAK, OBJECT } from "./types";
import type {
  Attrs,
  Block,
  Container,
  InlineAtom,
  MarkRun,
  MarkValue,
  Point,
  ViewNode,
} from "./types";

type Keyed = {
  key: string;
  node: PMNode;
  parent: Keyed | null;
  kind: "root" | "container" | "text" | "atom";
  children: Keyed[];
  // Each cache holds what it was computed from, and is reused while that is unchanged.
  container: {
    node: PMNode;
    outer: readonly Container[];
    index: number;
    chain: Container[];
  } | null;
  flat: { node: PMNode; chain: readonly Container[]; lead: number; blocks: Block[] } | null;
};

const NO_CONTAINERS: readonly Container[] = [];

// The document as the blocks a native text view holds, kept in step with the ProseMirror
// document by node identity: an unchanged node keeps its key and its block object.
export class TextModel {
  blocks: Block[] = [];
  private root: Keyed;
  private byKey = new Map<string, Keyed>();
  private nextKey = 1;
  // starts[i] is the position before the i-th top-level node, right up to index `measured`.
  private starts = [0];
  private measured = 0;
  // How many blocks at each end are the same objects as when `takeUnchanged` was last called.
  private unchanged = { start: Infinity, end: Infinity };

  constructor(
    doc: PMNode,
    private definitions: Definitions,
  ) {
    this.root = this.build(doc, null, "root");
    this.flatten();
  }

  get doc(): PMNode {
    return this.root.node;
  }

  // Only the top-level nodes that changed are walked: on a long document everything else is
  // array copies, which stay fast where JavaScript is interpreted.
  update(doc: PMNode) {
    const root = this.root;
    if (doc === root.node) return;
    root.node = doc;
    const old = root.children;
    const changed = this.reconcile(root);
    if (!changed) return;
    const { start, oldEnd, newEnd } = changed;
    this.measured = Math.min(this.measured, start);

    const blocks = this.blocks;
    let removed = 0;
    let first: Block | undefined;
    for (let index = start; index < oldEnd; index++) {
      const held = old[index]!.flat!.blocks;
      first ??= held[0];
      removed += held.length;
    }
    let at = 0;
    if (first) {
      at = blocks.indexOf(first);
    } else {
      for (let index = start - 1; index >= 0; index--) {
        const held = old[index]!.flat!.blocks;
        if (held.length) {
          at = blocks.indexOf(held[held.length - 1]!) + 1;
          break;
        }
      }
    }
    const inserted: Block[] = [];
    for (let index = start; index < newEnd; index++) {
      this.collect(root.children[index]!, NO_CONTAINERS, 0, 0, doc, inserted);
    }
    this.blocks = blocks.slice(0, at).concat(inserted, blocks.slice(at + removed));
    this.unchanged.start = Math.min(this.unchanged.start, at);
    this.unchanged.end = Math.min(this.unchanged.end, blocks.length - at - removed);
  }

  takeUnchanged(): { start: number; end: number } {
    const taken = this.unchanged;
    this.unchanged = { start: Infinity, end: Infinity };
    return taken;
  }

  has(key: string) {
    return this.byKey.has(key);
  }

  kindOf(key: string) {
    return this.byKey.get(key)?.kind ?? null;
  }

  // The position before the node with this key, and the node.
  locate(key: string): { pos: number; node: PMNode } | null {
    const keyed = this.byKey.get(key);
    if (!keyed || keyed.kind === "root") return null;
    return { pos: this.before(keyed), node: keyed.node };
  }

  toPos(point: Point): number | null {
    const keyed = this.byKey.get(point.block);
    if (!keyed) return null;
    const before = this.before(keyed);
    if (keyed.kind === "text") return before + 1 + sizeOfUnits(keyed.node, point.offset);
    return point.offset > 0 ? before + keyed.node.nodeSize : before;
  }

  // `bias` picks the side when the position lies between two blocks: 1 the block after.
  toPoint(pos: number, bias: 1 | -1 = 1): Point | null {
    const $pos = this.root.node.resolve(pos);
    let current = this.root;
    for (let depth = 0; ; depth++) {
      if (current.kind === "text") {
        const inside =
          depth === $pos.depth ? $pos.parentOffset : $pos.before(depth + 1) - $pos.start(depth);
        return { block: current.key, offset: unitsOfSize(current.node, inside) };
      }
      if (current.kind === "atom") return { block: current.key, offset: 0 };
      if (depth === $pos.depth) {
        const index = $pos.index(depth);
        const after = current.children[index];
        const before = current.children[index - 1];
        if (after && (bias === 1 || !before)) return edge(after, "start");
        return before ? edge(before, "end") : null;
      }
      const next = current.children[$pos.index(depth)];
      if (!next) return null;
      current = next;
    }
  }

  private before(keyed: Keyed): number {
    let pos = 0;
    let current = keyed;
    for (;;) {
      const parent: Keyed = current.parent!;
      if (parent.kind === "root") break;
      for (const sibling of parent.children) {
        if (sibling === current) break;
        pos += sibling.node.nodeSize;
      }
      pos += 1;
      current = parent;
    }
    const top = this.root.children;
    const index = top.indexOf(current);
    const starts = this.starts;
    while (this.measured < index) {
      starts[this.measured + 1] = starts[this.measured]! + top[this.measured]!.node.nodeSize;
      this.measured++;
    }
    return pos + starts[index]!;
  }

  private build(node: PMNode, parent: Keyed | null, kind?: "root"): Keyed {
    const keyed: Keyed = {
      key: kind ? "root" : `b${(this.nextKey++).toString(36)}`,
      node,
      parent,
      kind: kind ?? tierOf(node, this.definitions),
      children: [],
      container: null,
      flat: null,
    };
    this.byKey.set(keyed.key, keyed);
    if (keyed.kind === "root" || keyed.kind === "container") {
      for (let index = 0; index < node.childCount; index++) {
        keyed.children.push(this.build(node.child(index), keyed));
      }
    }
    return keyed;
  }

  private drop(keyed: Keyed) {
    this.byKey.delete(keyed.key);
    for (const child of keyed.children) this.drop(child);
  }

  // Unchanged children are found by identity from both ends. What is left in the middle is
  // paired in order, so a split or a join keeps the first block's key.
  private reconcile(parent: Keyed): { start: number; oldEnd: number; newEnd: number } | null {
    const nodes = parent.node.content.content;
    const old = parent.children;
    const count = nodes.length;
    let start = 0;
    while (start < old.length && start < count && old[start]!.node === nodes[start]) start++;
    let oldEnd = old.length;
    let newEnd = count;
    while (oldEnd > start && newEnd > start && old[oldEnd - 1]!.node === nodes[newEnd - 1]) {
      oldEnd--;
      newEnd--;
    }
    if (start === oldEnd && start === newEnd) return null;

    const middle: Keyed[] = [];
    let from = start;
    while (from < oldEnd && from < newEnd && this.pairs(old[from]!, nodes[from]!)) {
      middle.push(this.adopt(old[from]!, nodes[from]!));
      from++;
    }
    const tail: Keyed[] = [];
    let oldTail = oldEnd;
    let newTail = newEnd;
    while (oldTail > from && newTail > from && this.pairs(old[oldTail - 1]!, nodes[newTail - 1]!)) {
      tail.push(this.adopt(old[oldTail - 1]!, nodes[newTail - 1]!));
      oldTail--;
      newTail--;
    }
    for (let index = from; index < oldTail; index++) this.drop(old[index]!);
    for (let index = from; index < newTail; index++) middle.push(this.build(nodes[index]!, parent));
    parent.children = old.slice(0, start).concat(middle, tail.reverse(), old.slice(oldEnd));
    return { start, oldEnd, newEnd };
  }

  // A paragraph that becomes a heading, or a bullet list that becomes a numbered one, is
  // still the same block to the view. An object of another type is another object.
  private pairs(keyed: Keyed, node: PMNode) {
    if (keyed.kind !== tierOf(node, this.definitions)) return false;
    return keyed.kind !== "atom" || keyed.node.type === node.type;
  }

  private adopt(keyed: Keyed, node: PMNode): Keyed {
    if (keyed.node === node) return keyed;
    keyed.node = node;
    if (keyed.kind === "container") this.reconcile(keyed);
    return keyed;
  }

  private flatten() {
    const out: Block[] = [];
    const root = this.root;
    for (const child of root.children) this.collect(child, NO_CONTAINERS, 0, 0, root.node, out);
    this.blocks = out;
  }

  private collect(
    keyed: Keyed,
    outer: readonly Container[],
    lead: number,
    index: number,
    parent: PMNode,
    out: Block[],
  ) {
    const node = keyed.node;
    let chain = outer;
    if (keyed.kind === "container") {
      const cached = keyed.container;
      if (cached && cached.node === node && cached.outer === outer && cached.index === index) {
        chain = cached.chain;
      } else {
        const definition = this.definitions.blocks[node.type.name];
        const style =
          definition?.tier === "container" && definition.style
            ? definition.style(node, { parent, index })
            : {};
        // A container whose own attributes and style are unchanged keeps its chain, so the
        // blocks under it are not sent again because a sibling changed.
        if (
          cached &&
          cached.outer === outer &&
          cached.node.attrs === node.attrs &&
          sameJSON(cached.chain[cached.chain.length - 1]!.style, style)
        ) {
          chain = cached.chain;
        } else {
          chain = [...outer, { key: keyed.key, type: node.type.name, attrs: node.attrs, style }];
        }
        keyed.container = { node, outer, index, chain: chain as Container[] };
      }
    }

    const flat = keyed.flat;
    if (flat && flat.node === node && flat.chain === chain && flat.lead === lead) {
      for (const block of flat.blocks) out.push(block);
      return;
    }

    let blocks: Block[];
    if (keyed.kind === "container") {
      blocks = [];
      const depth = outer.length;
      for (let child = 0; child < keyed.children.length; child++) {
        const childLead = child === 0 ? Math.min(lead, depth) : depth + 1;
        this.collect(keyed.children[child]!, chain, childLead, child, node, blocks);
      }
    } else {
      blocks = [this.block(keyed, chain, lead)];
    }
    keyed.flat = { node, chain, lead, blocks };
    for (const block of blocks) out.push(block);
  }

  private block(keyed: Keyed, containers: readonly Container[], lead: number): Block {
    const node = keyed.node;
    const base = { key: keyed.key, type: node.type.name, attrs: node.attrs, containers, lead };
    if (keyed.kind === "atom") {
      const { view, label } = this.object(node);
      return { ...base, kind: "atom", text: OBJECT, runs: [], atoms: [], code: false, view, label };
    }
    const { text, runs, atoms } = this.inline(node);
    return { ...base, kind: "text", text, runs, atoms, code: node.type.spec.code === true };
  }

  private object(node: PMNode): { view: ViewNode; label: string } {
    const definition = this.definitions.blocks[node.type.name];
    const atom = definition?.tier === "atom" ? definition : null;
    return {
      view: atom?.view?.(node) ?? { kind: "text", text: node.type.name, style: "secondary" },
      label: atom?.label?.(node) ?? node.type.name,
    };
  }

  private inline(node: PMNode): { text: string; runs: MarkRun[]; atoms: InlineAtom[] } {
    let text = "";
    const runs: MarkRun[] = [];
    const atoms: InlineAtom[] = [];
    let open: { from: number; marks: readonly Mark[] } | null = null;
    const close = (to: number) => {
      if (open && open.marks.length && to > open.from) {
        runs.push({ from: open.from, to, marks: open.marks.map(markValue) });
      }
      open = null;
    };
    node.forEach((child) => {
      const at = text.length;
      if (!open || !sameMarks(open.marks, child.marks)) {
        close(at);
        open = { from: at, marks: child.marks };
      }
      if (child.isText) {
        text += child.text;
      } else if (child.type.name === this.definitions.lineBreak) {
        text += LINE_BREAK;
      } else {
        text += OBJECT;
        atoms.push({ at, type: child.type.name, attrs: child.attrs, ...this.object(child) });
      }
    });
    close(text.length);
    return { text, runs, atoms };
  }
}

function edge(keyed: Keyed, side: "start" | "end"): Point | null {
  let current = keyed;
  while (current.kind === "container") {
    const next =
      side === "start" ? current.children[0] : current.children[current.children.length - 1];
    if (!next) return null;
    current = next;
  }
  if (side === "start") return { block: current.key, offset: 0 };
  return {
    block: current.key,
    offset: current.kind === "atom" ? 1 : unitsOfSize(current.node, current.node.content.size),
  };
}

// An inline node with content (inline math) is one object to the view but several positions
// in the document, so offsets and positions differ after it.
function unitsOfSize(textblock: PMNode, size: number): number {
  let units = 0;
  let passed = 0;
  for (let index = 0; index < textblock.childCount && passed < size; index++) {
    const child = textblock.child(index);
    if (child.isText) {
      const take = Math.min(child.nodeSize, size - passed);
      units += take;
      passed += take;
    } else {
      if (passed + child.nodeSize > size) break;
      units += 1;
      passed += child.nodeSize;
    }
  }
  return units;
}

function sizeOfUnits(textblock: PMNode, units: number): number {
  let size = 0;
  let left = units;
  for (let index = 0; index < textblock.childCount && left > 0; index++) {
    const child = textblock.child(index);
    if (child.isText) {
      const take = Math.min(child.nodeSize, left);
      size += take;
      left -= take;
    } else {
      size += child.nodeSize;
      left -= 1;
    }
  }
  return size;
}

function markValue(mark: Mark): MarkValue {
  return Object.keys(mark.attrs).length
    ? { type: mark.type.name, attrs: mark.attrs }
    : { type: mark.type.name };
}

function sameMarks(a: readonly Mark[], b: readonly Mark[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (!a[index]!.eq(b[index]!)) return false;
  return true;
}

export function sameJSON(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!sameJSON((a as Attrs)[key], (b as Attrs)[key])) return false;
  }
  return true;
}

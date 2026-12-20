import type { Mark, Node as PMNode } from "prosemirror-model";
import type { Mappable } from "prosemirror-transform";

import { Decorations } from "./decorations";
import type { DecorationSpec } from "./decorations";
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
  // A "fold" stands for the children a folded container hides; its node is the container's.
  kind: "root" | "container" | "text" | "atom" | "fold";
  // A folded container's children are the ones it leaves in view, then its `fold`.
  children: Keyed[];
  fold: Keyed | null;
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
const NO_ATTRS: Attrs = {};
const NO_MARKS: readonly Mark[] = [];

export type Unchanged = {
  start: number;
  end: number;
  redecorated: { old: Block; block: Block }[];
};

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
  private decorations = new Decorations();
  // Blocks given new decorations outside the changed range, with the object they replaced.
  private redecorated = new Map<string, Block>();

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
    if (!changed) {
      if (!this.decorations.idle) this.redecorate(this.decorations.sync(null, this.cut));
      return;
    }
    const { start, oldEnd, newEnd } = changed;
    this.measured = Math.min(this.measured, start);
    const redecorate = this.decorations.idle
      ? null
      : this.decorations.sync({ from: this.startOf(start), to: this.startOf(newEnd) }, this.cut);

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
    if (redecorate?.length) this.redecorate(redecorate);
  }

  // How many blocks at each end are the objects they were at the last call, and the blocks
  // between those that only got other decorations (by key, with the object they replaced).
  takeUnchanged(): Unchanged {
    const redecorated: Unchanged["redecorated"] = [];
    for (const [key, old] of this.redecorated) {
      const block = this.byKey.get(key)?.flat?.blocks[0];
      if (block) redecorated.push({ old, block });
    }
    const taken = { ...this.unchanged, redecorated };
    this.unchanged = { start: Infinity, end: Infinity };
    this.redecorated = new Map();
    return taken;
  }

  // Replaces one named group of decorations. Call it with the model up to date.
  decorate(group: string, specs: readonly DecorationSpec[]) {
    const size = this.root.node.content.size;
    const clamp = (pos: number) => Math.max(0, Math.min(size, pos));
    this.decorations.set(
      group,
      specs.map((spec) => ({ ...spec, from: clamp(spec.from), to: clamp(spec.to) })),
    );
    this.redecorate(this.decorations.sync(null, this.cut));
  }

  // Every transaction's mapping goes through here, before `update` sees its document.
  mapDecorations(mapping: Mappable) {
    if (!this.decorations.idle) this.decorations.map(mapping);
  }

  decorationSpecs(): Map<string, DecorationSpec[]> {
    return this.decorations.specs();
  }

  private cut = (from: number, to: number) => {
    const start = this.toPoint(from, 1);
    if (!start) return [];
    if (from === to) return [{ key: start.block, from: start.offset, to: start.offset }];
    const end = this.toPoint(to, -1);
    if (!end) return [];
    const pieces: { key: string; from: number; to: number }[] = [];
    let keyed: Keyed | null = this.byKey.get(start.block)!;
    let offset = start.offset;
    while (keyed) {
      const last = keyed.key === end.block;
      const stop = last ? end.offset : lengthOf(keyed);
      if (stop > offset) pieces.push({ key: keyed.key, from: offset, to: stop });
      if (last) break;
      keyed = nextLeaf(keyed);
      offset = 0;
    }
    return pieces;
  };

  private redecorate(keys: readonly string[]) {
    let copied = false;
    for (const key of keys) {
      const keyed = this.byKey.get(key);
      const old = keyed?.flat?.blocks[0];
      const list = this.decorations.list(key);
      if (!keyed || !old || old.decorations === list) continue;
      const { decorations: _, ...rest } = old;
      const block: Block = list ? { ...rest, decorations: list } : rest;
      if (!copied) {
        this.blocks = this.blocks.slice();
        copied = true;
      }
      replace(this.blocks, old, block);
      for (let at: Keyed | null = keyed; at?.flat; at = at.parent)
        replace(at.flat.blocks, old, block);
      if (!this.redecorated.has(key)) this.redecorated.set(key, old);
    }
  }

  has(key: string) {
    return this.byKey.has(key);
  }

  kindOf(key: string) {
    const kind = this.byKey.get(key)?.kind;
    return kind === "fold" ? "atom" : (kind ?? null);
  }

  // The position before the node with this key, and the node. A fold block is its container.
  locate(key: string): { pos: number; node: PMNode } | null {
    const found = this.byKey.get(key);
    const keyed = found?.kind === "fold" ? found.parent : found;
    if (!keyed || keyed.kind === "root") return null;
    return { pos: this.before(keyed), node: keyed.node };
  }

  // A fold block's offset 0 is where the hidden children start, 1 the end of its container.
  toPos(point: Point): number | null {
    const keyed = this.byKey.get(point.block);
    if (!keyed) return null;
    const before = this.before(keyed);
    if (keyed.kind === "text") return before + 1 + sizeOfUnits(keyed.node, point.offset);
    if (keyed.kind === "fold") {
      return point.offset > 0 ? this.before(keyed.parent!) + keyed.node.nodeSize - 1 : before;
    }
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
      const index = $pos.index(depth);
      if (depth === $pos.depth) {
        const after = slot(current, index);
        const before = index > 0 ? slot(current, index - 1) : undefined;
        if (after && (bias === 1 || !before)) return edge(after, "start");
        return before ? edge(before, "end") : null;
      }
      const next = slot(current, index);
      if (!next) return null;
      if (next.kind === "fold") return { block: next.key, offset: 0 };
      current = next;
    }
  }

  // A fold's position is where the children it hides start: after all its siblings.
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
    return pos + this.startOf(this.root.children.indexOf(current));
  }

  // The position before the top-level node at `index`.
  private startOf(index: number): number {
    const top = this.root.children;
    const starts = this.starts;
    while (this.measured < index) {
      starts[this.measured + 1] = starts[this.measured]! + top[this.measured]!.node.nodeSize;
      this.measured++;
    }
    return starts[index]!;
  }

  private build(node: PMNode, parent: Keyed | null, kind?: "root" | "fold"): Keyed {
    const keyed: Keyed = {
      key: kind === "root" ? "root" : `b${(this.nextKey++).toString(36)}`,
      node,
      parent,
      kind: kind ?? tierOf(node, this.definitions),
      children: [],
      fold: null,
      container: null,
      flat: null,
    };
    this.byKey.set(keyed.key, keyed);
    if (keyed.kind === "root" || keyed.kind === "container") {
      const shown = this.shown(node);
      for (let index = 0; index < shown; index++) {
        keyed.children.push(this.build(node.child(index), keyed));
      }
      this.refold(keyed);
    }
    return keyed;
  }

  private drop(keyed: Keyed) {
    this.byKey.delete(keyed.key);
    for (const child of keyed.children) this.drop(child);
    if (keyed.fold) this.drop(keyed.fold);
  }

  // How many of a container's children are in view: all, or those a fold leaves.
  private shown(node: PMNode): number {
    const definition = this.definitions.blocks[node.type.name];
    if (definition?.tier !== "container" || !definition.folded?.(node)) return node.childCount;
    return Math.min(node.childCount, definition.shownWhenFolded?.(node) ?? 0);
  }

  // A fold block while children are hidden; its key lasts until they are shown again.
  private refold(keyed: Keyed) {
    const hides = keyed.node.childCount > keyed.children.length;
    if (hides && keyed.fold) keyed.fold.node = keyed.node;
    else if (hides) keyed.fold = this.build(keyed.node, keyed, "fold");
    else if (keyed.fold) {
      this.drop(keyed.fold);
      keyed.fold = null;
    }
  }

  // Unchanged children are found by identity from both ends. What is left in the middle is
  // paired in order, so a split or a join keeps the first block's key.
  private reconcile(parent: Keyed): { start: number; oldEnd: number; newEnd: number } | null {
    const all = parent.node.content.content;
    const shown = parent.kind === "root" ? all.length : this.shown(parent.node);
    const nodes = shown === all.length ? all : all.slice(0, shown);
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
    if (keyed.kind === "container") {
      this.reconcile(keyed);
      this.refold(keyed);
    }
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
            ? definition.style(node, { parent, index, outer })
            : {};
        // A container whose type, attributes and style are unchanged keeps its chain, so the
        // blocks under it are not sent again because a sibling changed. Attributes are
        // compared by value: a Yjs change builds new attribute objects.
        if (
          cached &&
          cached.outer === outer &&
          cached.node.type === node.type &&
          (cached.node.attrs === node.attrs || sameJSON(cached.node.attrs, node.attrs)) &&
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
      append(out, flat.blocks);
      return;
    }

    let blocks: Block[];
    if (keyed.kind === "container") {
      blocks = [];
      const depth = outer.length;
      const children = slots(keyed);
      for (let child = 0; child < children.length; child++) {
        const childLead = child === 0 ? Math.min(lead, depth) : depth + 1;
        this.collect(children[child]!, chain, childLead, child, node, blocks);
      }
    } else {
      blocks = [this.block(keyed, chain, lead)];
    }
    keyed.flat = { node, chain, lead, blocks };
    append(out, blocks);
  }

  // Opening a document builds every block, without a JIT on a phone: no spreads or closures.
  private block(keyed: Keyed, containers: readonly Container[], lead: number): Block {
    const node = keyed.node;
    const { key } = keyed;
    let block: Block;
    if (keyed.kind === "text") {
      block = this.textBlock(key, node, containers, lead);
    } else if (keyed.kind === "fold") {
      const hidden = node.childCount - keyed.parent!.children.length;
      const label = `${hidden} hidden ${hidden === 1 ? "block" : "blocks"}`;
      const view: ViewNode = { kind: "button", label, event: "unfold" };
      block = {
        key,
        type: "fold",
        attrs: NO_ATTRS,
        containers,
        lead,
        kind: "atom",
        text: OBJECT,
        runs: [],
        atoms: [],
        code: false,
        view,
        label,
      };
    } else {
      const { view, label } = this.object(node);
      block = {
        key,
        type: node.type.name,
        attrs: node.attrs,
        containers,
        lead,
        kind: "atom",
        text: OBJECT,
        runs: [],
        atoms: [],
        code: false,
        view,
        label,
      };
    }
    const decorations = this.decorations.list(key);
    if (decorations) block.decorations = decorations;
    return block;
  }

  private object(node: PMNode): { view: ViewNode; label: string } {
    const definition = this.definitions.blocks[node.type.name];
    const atom = definition?.tier === "atom" ? definition : null;
    return {
      view: atom?.view?.(node) ?? { kind: "text", text: node.type.name, style: "secondary" },
      label: atom?.label?.(node) ?? node.type.name,
    };
  }

  private textBlock(
    key: string,
    node: PMNode,
    containers: readonly Container[],
    lead: number,
  ): Block {
    let text = "";
    const runs: MarkRun[] = [];
    const atoms: InlineAtom[] = [];
    const children = node.content.content;
    let from = 0;
    let marks: readonly Mark[] = NO_MARKS;
    for (let index = 0; index < children.length; index++) {
      const child = children[index]!;
      const at = text.length;
      if (!sameMarks(marks, child.marks)) {
        if (marks.length && at > from) runs.push({ from, to: at, marks: marks.map(markValue) });
        from = at;
        marks = child.marks;
      }
      if (child.isText) {
        text += child.text;
      } else if (child.type.name === this.definitions.lineBreak) {
        text += LINE_BREAK;
      } else {
        text += OBJECT;
        const { view, label } = this.object(child);
        atoms.push({ at, type: child.type.name, attrs: child.attrs, view, label });
      }
    }
    if (marks.length && text.length > from) {
      runs.push({ from, to: text.length, marks: marks.map(markValue) });
    }
    const code = node.type.spec.code === true;
    return {
      key,
      type: node.type.name,
      attrs: node.attrs,
      containers,
      lead,
      kind: "text",
      text,
      runs,
      atoms,
      code,
    };
  }
}

function append(out: Block[], blocks: readonly Block[]) {
  for (let index = 0; index < blocks.length; index++) out.push(blocks[index]!);
}

function replace(blocks: Block[], old: Block, block: Block) {
  const index = blocks.indexOf(old);
  if (index >= 0) blocks[index] = block;
}

function lengthOf(keyed: Keyed) {
  return keyed.kind === "text" ? unitsOfSize(keyed.node, keyed.node.content.size) : 1;
}

// What a container holds in the text model, its fold last.
function slots(keyed: Keyed): readonly Keyed[] {
  return keyed.fold ? [...keyed.children, keyed.fold] : keyed.children;
}

function slot(keyed: Keyed, index: number): Keyed | undefined {
  return index < keyed.children.length ? keyed.children[index] : (keyed.fold ?? undefined);
}

function firstLeaf(keyed: Keyed): Keyed | null {
  if (keyed.kind !== "container") return keyed;
  for (const child of slots(keyed)) {
    const leaf = firstLeaf(child);
    if (leaf) return leaf;
  }
  return null;
}

function nextLeaf(keyed: Keyed): Keyed | null {
  let current = keyed;
  while (current.parent) {
    const siblings = slots(current.parent);
    for (let index = siblings.indexOf(current) + 1; index < siblings.length; index++) {
      const leaf = firstLeaf(siblings[index]!);
      if (leaf) return leaf;
    }
    current = current.parent;
  }
  return null;
}

function edge(keyed: Keyed, side: "start" | "end"): Point | null {
  let current = keyed;
  while (current.kind === "container") {
    const next =
      side === "start"
        ? (current.children[0] ?? current.fold)
        : (current.fold ?? current.children[current.children.length - 1]);
    if (!next) return null;
    current = next;
  }
  if (side === "start") return { block: current.key, offset: 0 };
  return {
    block: current.key,
    offset: current.kind === "text" ? unitsOfSize(current.node, current.node.content.size) : 1,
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

// A block that is still on the page after a change keeps its Yjs item, whatever it says and wherever it now stands:
// what someone else is typing in it is in that item. y-tiptap goes by what blocks say, and writes a list again when an
// item leaves it. packages/plume-yjs and packages/editor each have this file, and a test that the two are one.
import type { Node } from "prosemirror-model";
import * as Y from "yjs";

type Mapped = { pos: number; deletedAcross: boolean; deletedAfter: boolean };
export type Change = {
  before: Node;
  after: Node;
  mapping: { mapResult(pos: number, assoc?: number): Mapped };
  // Where the person was: of two that cannot both keep their item, the other's line does.
  selection: { from: number; to: number };
};

// Something in the page that holds no other blocks: a line, a divider, an emptied container.
type Leaf = { node: Node; pos: number };
// With the leaves in it: `lo` to `hi`.
type Block = { node: Node; pos: number; lo: number; hi: number; kids: Block[] };
// Which leaf of the new page an old one is, and whether it was taken out and put in there. `isIn`: its words went into
// that one, which is another's.
type Fate = { to: number; isMoved: boolean; isIn: boolean; isOwn: boolean };

const isLeaf = (node: Node) => node.isTextblock || node.isAtom || node.childCount === 0;

function blocksIn(parent: Node, start: number, from: number, to: number, leaves: Leaf[]): Block[] {
  const blocks: Block[] = [];
  let pos = start;
  for (let index = 0; index < to; index++) {
    const node = parent.child(index);
    if (index >= from) {
      const lo = leaves.length;
      const kids = isLeaf(node) ? [] : blocksIn(node, pos + 1, 0, node.childCount, leaves);
      if (isLeaf(node)) leaves.push({ node, pos });
      blocks.push({ node, pos, lo, hi: leaves.length, kids });
    }
    pos += node.nodeSize;
  }
  return blocks;
}

function lineAround(leaves: readonly Leaf[], pos: number): number {
  let [low, high] = [0, leaves.length - 1];
  while (low <= high) {
    const middle = (low + high) >> 1;
    const leaf = leaves[middle]!;
    if (pos <= leaf.pos) high = middle - 1;
    else if (pos >= leaf.pos + leaf.node.nodeSize) low = middle + 1;
    else return leaf.node.isTextblock ? middle : -1;
  }
  return -1;
}

function fatesOf(old: readonly Leaf[], now: readonly Leaf[], change: Change): Fate[] {
  const { mapping, selection } = change;
  const isOwn = ({ node, pos }: Leaf) =>
    pos <= selection.to && pos + node.nodeSize > selection.from;
  const taken = new Set<number>();
  const objects = new Map<Node, number>();
  now.forEach(({ node }, index) => void (objects.has(node) || objects.set(node, index)));
  const fates = old.map((leaf): Fate | null => {
    const { node, pos } = leaf;
    const to = objects.get(node);
    if (to === undefined || taken.has(to)) return null;
    taken.add(to);
    const isMoved = node.isTextblock
      ? mapping.mapResult(pos + 1, 1).deletedAcross
      : mapping.mapResult(pos, 1).deletedAfter;
    return { to, isMoved, isIn: false, isOwn: isOwn(leaf) };
  });
  const others = old.map((_, index) => index).sort((a, b) => +isOwn(old[a]!) - +isOwn(old[b]!));
  for (const index of others) {
    const { node, pos } = old[index]!;
    if (fates[index] || !node.isTextblock) continue;
    const start = mapping.mapResult(pos + 1, 1);
    const end = mapping.mapResult(pos + node.nodeSize - 1, -1);
    if (start.deletedAcross && end.deletedAcross) continue;
    const [first, last] = [lineAround(now, start.pos), lineAround(now, end.pos)];
    let to = first < 0 ? last : first;
    // Split in two: the first, unless none of the words are in it.
    if (first >= 0 && last >= 0 && first !== last) {
      const { pos: at, node: line } = now[first]!;
      if (start.pos === at + line.nodeSize - 1) to = last;
    }
    if (to < 0) continue;
    fates[index] = { to, isMoved: false, isIn: taken.has(to), isOwn: isOwn(old[index]!) };
    taken.add(to);
  }
  // Taken out and put in again as a copy. Only what this very change put in is looked at.
  const copies = new Map<string, number[]>();
  const nameOf = ({ node }: Leaf) => `${node.type.name} ${node.textContent}`;
  now.forEach((leaf, index) => {
    if (taken.has(index)) return;
    const name = nameOf(leaf);
    copies.set(name, [...(copies.get(name) ?? []), index]);
  });
  return old.map((leaf, index) => {
    const fate = fates[index];
    if (fate) return fate;
    const some = copies.get(nameOf(leaf)) ?? [];
    const at = some.findIndex((copy) => now[copy]!.node.eq(leaf.node));
    if (at < 0) return { to: -1, isMoved: false, isIn: false, isOwn: isOwn(leaf) };
    return { to: some.splice(at, 1)[0]!, isMoved: true, isIn: false, isOwn: isOwn(leaf) };
  });
}

type Plan = { weight: number; pairs: [old: number, now: number][] };

// Which blocks of one place are which of another's, in order, for the most lines that keep their items: Yjs can
// neither move an item nor put it in another.
function planner(fates: readonly Fate[]) {
  const known = new Map<Block, Map<Block, number>>();
  const weigh = (old: Block, now: Block): number => {
    if (old.node.type !== now.node.type) return 0;
    if (isLeaf(old.node) || isLeaf(now.node)) {
      const { to, isIn, isMoved, isOwn } = fates[old.lo]!;
      const isSame = isLeaf(old.node) && isLeaf(now.node) && !isIn && to === now.lo;
      return isSame ? (isMoved ? 500 : 1000) - (isOwn ? 100 : 0) : 0;
    }
    const held = known.get(old)?.get(now);
    if (held !== undefined) return held;
    const weight = 1 + plan(old.kids, now.kids).weight;
    if (!known.has(old)) known.set(old, new Map());
    known.get(old)!.set(now, weight);
    return weight;
  };
  const plan = (old: readonly Block[], now: readonly Block[]): Plan => {
    type Pair = { i: number; j: number; sum: number; before: Pair | null };
    // The best that ends at or before each block of the new place (a Fenwick tree).
    const best: (Pair | null)[] = Array.from({ length: now.length + 1 }, () => null);
    const upTo = (j: number) => {
      let found: Pair | null = null;
      for (let at = j; at > 0; at -= at & -at)
        if (best[at] && (!found || best[at]!.sum > found.sum)) found = best[at]!;
      return found;
    };
    const holding = (leaf: number) => {
      let [low, high] = [0, now.length - 1];
      while (low < high) {
        const middle = (low + high) >> 1;
        if (now[middle]!.hi <= leaf) low = middle + 1;
        else high = middle;
      }
      return now[low] && now[low]!.lo <= leaf && leaf < now[low]!.hi ? low : -1;
    };
    old.forEach((block, i) => {
      const some = new Set<number>();
      for (let leaf = block.lo; leaf < block.hi; leaf++) {
        const { to } = fates[leaf]!;
        if (to >= 0) some.add(holding(to));
      }
      // The last first: a block is one of them only.
      for (const j of [...some].filter((each) => each >= 0).sort((a, b) => b - a)) {
        const weight = weigh(block, now[j]!);
        if (!weight) continue;
        const before = upTo(j);
        const pair: Pair = { i, j, sum: weight + (before?.sum ?? 0), before };
        for (let at = j + 1; at <= now.length; at += at & -at)
          if (!best[at] || pair.sum > best[at]!.sum) best[at] = pair;
      }
    });
    const last = upTo(now.length);
    const pairs: Plan["pairs"] = [];
    for (let pair = last; pair; pair = pair.before) pairs.unshift([pair.i, pair.j]);
    return { weight: last?.sum ?? 0, pairs };
  };
  return plan;
}

// Those that are gone and those that are new between two that stay, of one kind, are written one into the other, as
// y-tiptap does: words typed anew over a line are a change to it.
function withReplaced(
  pairs: Plan["pairs"],
  old: readonly Block[],
  now: readonly Block[],
  isGone: (block: Block) => boolean,
  isNew: (block: Block) => boolean,
): Plan["pairs"] {
  const all: Plan["pairs"] = [];
  let [i, j] = [0, 0];
  for (const [nextOld, nextNow] of [...pairs, [old.length, now.length] as const]) {
    while (i < nextOld && j < nextNow) {
      if (!isGone(old[i]!)) i++;
      else if (!isNew(now[j]!) || old[i]!.node.type !== now[j]!.node.type) j++;
      else all.push([i++, j++]);
    }
    if (nextOld < old.length || nextNow < now.length) all.push([nextOld, nextNow]);
    [i, j] = [nextOld + 1, nextNow + 1];
  }
  return all;
}

type Type = Y.XmlFragment | Y.XmlText;
const isElement = (child: unknown): child is Y.XmlElement => child instanceof Y.XmlElement;

// The elements of all children, when the page's own and the document's are the same ones.
function elementsOf(holder: Y.XmlFragment, node: Node): Y.XmlElement[] | null {
  const children: unknown[] = holder.toArray();
  const isEach =
    children.length === node.childCount &&
    children.every(
      (child, index) => isElement(child) && child.nodeName === node.child(index).type.name,
    );
  return isEach ? (children as Y.XmlElement[]) : null;
}

// The line from a position on, or the last before it, and where in it that is.
function lineBeside(doc: Node, from: number): { to: Leaf; at: number } | null {
  let [next, last]: [Leaf | null, Leaf | null] = [null, null];
  doc.descendants((node, pos) => {
    if (next) return false;
    if (!node.isTextblock) return true;
    if (pos >= from) next = { node, pos };
    else last = { node, pos };
    return false;
  });
  if (next) return { to: next, at: 0 };
  return last && { to: last, at: (last as Leaf).node.content.size };
}

type Lost = {
  leaf: Leaf;
  line: Y.XmlElement;
  texts: OldText[];
  to: Leaf;
  isMoved: boolean;
  // Of an empty line that was taken away: where in the other one.
  at?: number;
};

export type Kept = {
  // What is left to write, from the top: elements that have another node than before, or are new and empty.
  changed: { element: Y.XmlElement; old: Node | null; node: Node; pos: number }[];
  // What those are in, the outermost first.
  around: { element: Y.XmlElement; node: Node }[];
  lost: Lost[];
};

// Takes the elements away that are gone and puts empty ones where there are new blocks, so that each block of the new
// page has its own element. Null where nothing but words changed, or where the page and the document are not in step.
export function keepBlocks(
  page: Y.XmlFragment,
  change: Change,
  forget: (type: Y.XmlElement) => void = () => {},
): Kept | null {
  let [old, now, start, startNow] = [change.before, change.after, 0, 0];
  const path: number[] = [];
  let [from, oldTo, nowTo] = [0, 0, 0];
  for (;;) {
    if (old.isTextblock || now.isTextblock) return null;
    [from, oldTo, nowTo] = [0, old.childCount, now.childCount];
    while (from < oldTo && from < nowTo && old.child(from) === now.child(from)) from++;
    while (oldTo > from && nowTo > from && old.child(oldTo - 1) === now.child(nowTo - 1)) {
      oldTo--;
      nowTo--;
    }
    if (from === oldTo && from === nowTo) return null;
    const [one, other] = [old.maybeChild(from), now.maybeChild(from)];
    const isOne = oldTo === from + 1 && nowTo === from + 1 && one!.type === other!.type;
    if (!isOne) break;
    if (isLeaf(one!) || isLeaf(other!)) return null;
    for (let index = 0; index < from; index++) {
      start += old.child(index).nodeSize;
      startNow += now.child(index).nodeSize;
    }
    path.push(from);
    [old, now, start, startNow] = [one!, other!, start + 1, startNow + 1];
  }

  const kept: Kept = { changed: [], around: [], lost: [] };
  let holder = page;
  let [outer, outerNow] = [change.before, change.after];
  for (const index of path) {
    const element: Y.XmlElement | undefined = elementsOf(holder, outer)?.[index];
    if (!element) return null;
    [outer, outerNow] = [outer.child(index), outerNow.child(index)];
    kept.around.push({ element, node: outerNow });
    if (!outer.sameMarkup(outerNow))
      kept.changed.push({ element, old: outer, node: outerNow, pos: -1 });
    holder = element;
  }
  if (!elementsOf(holder, old)) return null;

  const [oldLeaves, nowLeaves]: [Leaf[], Leaf[]] = [[], []];
  const oldBlocks = blocksIn(old, start, from, oldTo, oldLeaves);
  const nowBlocks = blocksIn(now, startNow, from, nowTo, nowLeaves);
  const fates = fatesOf(oldLeaves, nowLeaves, change);
  const plan = planner(fates);
  const cameFrom = new Set(fates.map(({ to }) => to));
  const isNone = (block: Block, is: (leaf: number) => boolean) => {
    for (let leaf = block.lo; leaf < block.hi; leaf++) if (is(leaf)) return false;
    return true;
  };
  const isGone = (block: Block) => isNone(block, (leaf) => fates[leaf]!.to >= 0);
  const isNew = (block: Block) => isNone(block, (leaf) => cameFrom.has(leaf));

  // Only empty lines were taken away: nobody deleted what someone is writing in one.
  const isOnlyEmpty = fates.every(({ to }, index) => {
    const { node } = oldLeaves[index]!;
    return to >= 0 || (node.isTextblock && !node.content.size);
  });
  const lose = (element: Y.XmlElement, block: Block) => {
    if (block.node.isTextblock) {
      const { to, isMoved } = fates[block.lo]!;
      const leaf = nowLeaves[to];
      if (to < 0 && isOnlyEmpty) {
        const beside = lineBeside(change.after, change.mapping.mapResult(block.pos, 1).pos);
        if (beside)
          kept.lost.push({ leaf: block, line: element, texts: [], isMoved: false, ...beside });
      }
      if (!leaf?.node.isTextblock) return;
      kept.lost.push({
        leaf: { node: block.node, pos: block.pos },
        line: element,
        texts: textsOf(element, block.node),
        to: leaf,
        isMoved,
      });
      return;
    }
    const inside = elementsOf(element, block.node);
    block.kids.forEach((kid, index) => void (inside && lose(inside[index]!, kid)));
  };
  const write = (into: Y.XmlFragment, node: Node, first: number, a: Block[], b: Block[]) => {
    const elements = elementsOf(into, node)!;
    const pairs = withReplaced(plan(a, b).pairs, a, b, isGone, isNew);
    const partner = new Map(pairs.map(([i, j]) => [j, i]));
    const stays = new Set(pairs.map(([i]) => i));
    a.forEach((block, i) => void (stays.has(i) || lose(elements[first + i]!, block)));
    let [at, next] = [first, 0];
    const drop = (to: number) => {
      const count = to - next;
      if (count > 0) {
        for (let i = next; i < to; i++) forget(elements[first + i]!);
        into.delete(at, count);
      }
      next = to;
    };
    const inner: (() => void)[] = [];
    b.forEach((block, j) => {
      const i = partner.get(j);
      if (i === undefined) {
        // What goes before the next that stays goes first, so that the new are where the old were.
        let to = next;
        while (to < a.length && !stays.has(to)) to++;
        drop(to);
        const element = new Y.XmlElement(block.node.type.name);
        into.insert(at++, [element]);
        kept.changed.push({ element, old: null, node: block.node, pos: block.pos });
        return;
      }
      drop(i);
      next = i + 1;
      at++;
      const [element, was] = [elements[first + i]!, a[i]!];
      if (was.node === block.node) return;
      const isHolder =
        was.kids.length > 0 && block.kids.length > 0 && elementsOf(element, was.node);
      if (!isHolder || !was.node.sameMarkup(block.node))
        kept.changed.push({ element, old: was.node, node: block.node, pos: block.pos });
      if (!isHolder) return;
      kept.around.push({ element, node: block.node });
      inner.push(() => write(element, was.node, 0, was.kids, block.kids));
    });
    drop(a.length);
    for (const run of inner) run();
  };
  write(holder, old, from, oldBlocks, nowBlocks);
  kept.changed.sort((a, b) => a.pos - b.pos);
  return kept;
}

// Letters side by side, of one client.
type Run = { client: number; clock: number; length: number; offset: number };
type OldText = { type: Y.XmlText; start: number; runs: Run[] };

function runsOf(text: Y.XmlText, start: number): Run[] {
  const runs: Run[] = [];
  let offset = start;
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    runs.push({ client: item.id.client, clock: item.id.clock, length: item.length, offset });
    offset += item.length;
  }
  return runs;
}

function textsOf(line: Y.XmlElement, node: Node): OldText[] {
  const objects = node.children.filter((child) => !child.isText);
  const texts: OldText[] = [];
  let start = 0;
  for (const child of line.toArray() as unknown[]) {
    if (child instanceof Y.XmlText) {
      texts.push({ type: child, start, runs: runsOf(child, start) });
      start += child.length;
    } else start += objects.shift()?.nodeSize ?? 1;
  }
  return texts;
}

type Link = {
  texts: Map<Type, number>;
  runs: Run[];
  line: Y.XmlElement;
  now: { line: Y.XmlElement; runs: Run[] };
  offsetNow(offset: number): number;
};
// Letters that were carried over, by where they are now.
type Carried = { client: number; clock: number; length: number; to: Y.ID };
type Place = { text: Y.XmlText; index: number };

const LIMIT = 5000;
const isIn = (id: Y.ID, run: { client: number; clock: number; length: number }) =>
  run.client === id.client && run.clock <= id.clock && id.clock < run.clock + run.length;

// Where Yjs cannot keep the item (a block in another list, or of another kind), the block was written again. What
// someone typed in the old one before they had that change arrives in an item that is deleted, and is carried over to
// the new one, as long as this page is open: by the one who made the change, as nobody else would do it too.
export class LateLetters {
  private lines = new Map<Y.XmlElement, Link>();
  private texts = new Map<Type, Link>();
  private carried: Carried[] = [];

  constructor(
    private readonly doc: Y.Doc,
    private readonly page: Y.XmlFragment,
    private readonly onError: (run: () => void) => void,
  ) {}

  listen(): () => void {
    const carry = (transaction: Y.Transaction) => this.onError(() => this.carry(transaction));
    this.doc.on("afterTransaction", carry);
    return () => this.doc.off("afterTransaction", carry);
  }

  // After the change is written.
  note(lost: readonly Lost[], { after, mapping }: Change) {
    for (const { leaf, line, texts, to, isMoved, at } of lost) {
      const now = this.lineAt(after, to.pos + 1);
      if (!now || now === line) continue;
      const { size } = to.node.content;
      const link: Link = {
        texts: new Map(texts.map(({ type, start }) => [type, start])),
        runs: texts.flatMap(({ runs }) => runs),
        line,
        now: { line: now, runs: textsOf(now, to.node).flatMap(({ runs }) => runs) },
        offsetNow(offset) {
          if (at !== undefined) return at;
          if (isMoved) return Math.min(offset, size);
          const { pos } = mapping.mapResult(leaf.pos + 1 + offset, -1);
          return Math.max(0, Math.min(size, pos - to.pos - 1));
        },
      };
      this.keep(line);
      this.lines.set(line, link);
      for (const { type } of texts) this.addText(type, link);
    }
    for (const line of this.lines.keys()) {
      if (this.lines.size <= LIMIT) break;
      this.lines.delete(line);
    }
  }

  private addText(type: Type, link: Link) {
    this.keep(type);
    this.texts.set(type, link);
  }

  // Yjs throws away what is deleted, and with it whatever arrives in it.
  private keep(type: Type) {
    for (let item = type._item; item && !item.keep; item = (item.parent as Type)._item)
      item.keep = true;
  }

  private lineAt(doc: Node, pos: number): Y.XmlElement | null {
    const $pos = doc.resolve(pos);
    let holder: Y.XmlFragment = this.page;
    for (let depth = 0; depth < $pos.depth; depth++) {
      const element: unknown = holder.get($pos.index(depth));
      if (!isElement(element) || element.nodeName !== $pos.node(depth + 1).type.name) return null;
      holder = element;
    }
    return holder as Y.XmlElement;
  }

  private carry(transaction: Y.Transaction) {
    if (!this.lines.size || transaction.local) return;
    const late: { item: Y.Item; words: string; link: Link }[] = [];
    for (const [client, end] of transaction.afterState) {
      const from = transaction.beforeState.get(client) ?? 0;
      if (from >= end) continue;
      const structs = this.doc.store.clients.get(client)!;
      for (let index = Y.findIndexSS(structs, from); index < structs.length; index++) {
        const item = structs[index]!;
        if (!(item instanceof Y.Item)) continue;
        const parent = item.parent as Type;
        if (item.content instanceof Y.ContentType) {
          // The first words in what was an empty line.
          const link = isElement(parent) ? this.lines.get(parent) : undefined;
          const { type } = item.content;
          if (!link || !(type instanceof Y.XmlText) || this.texts.has(type)) continue;
          link.texts.set(type, item.left ? Infinity : 0);
          this.addText(type, link);
        } else if (item.content instanceof Y.ContentString) {
          const link = this.texts.get(parent);
          if (link) late.push({ item, words: item.content.str, link });
        }
      }
    }
    if (!late.length) return;
    this.doc.transact(() => {
      // One may be beside another that came with it.
      while (late.length) {
        const at = late.findIndex(
          ({ item }) =>
            !item.origin ||
            !late.some((other) => isIn(item.origin!, spanOf(other.item)) && other.item !== item),
        );
        const [{ item, words, link }] = late.splice(Math.max(at, 0), 1) as [(typeof late)[number]];
        this.put(item, words, link);
      }
    }, this);
  }

  private put(item: Y.Item, words: string, link: Link) {
    const place = this.after(item, link) ?? this.startOf(link.line) ?? this.startOf(link.now.line);
    if (!place) return;
    const { clientID } = this.doc;
    const clock = Y.getState(this.doc.store, clientID);
    place.text.insert(place.index, words);
    this.carried.push({ ...spanOf(item), to: Y.createID(clientID, clock) });
  }

  // What the letter an old one follows is now.
  private after(item: Y.Item, link: Link): Place | null {
    let id = item.origin;
    while (id) {
      const now = this.idNow(id, link);
      if (now) return this.placeAfter(now);
      const left: Y.Item | null = (Y.getItem(this.doc.store, id) as Y.Item).left;
      id = left ? Y.createID(left.id.client, left.id.clock + left.length - 1) : null;
    }
    const start = link.texts.get(item.parent as Type) ?? 0;
    const isLater = start > 0 || link.offsetNow(0) > 0;
    return isLater ? this.placeAt(link, start) : null;
  }

  // The one that stands for it since an undo put it back.
  private redone(id: Y.ID): Y.ID | null {
    let now = id;
    for (;;) {
      const item = Y.getItem(this.doc.store, now);
      if (!(item instanceof Y.Item)) return null;
      if (!item.redone) return now !== id && !item.deleted ? now : null;
      now = Y.createID(item.redone.client, item.redone.clock + now.clock - item.id.clock);
    }
  }

  private idNow(id: Y.ID, link: Link): Y.ID | null {
    const redone = this.redone(id);
    if (redone) return redone;
    const carried = [...this.carried].reverse().find((run) => isIn(id, run));
    if (carried) return Y.createID(carried.to.client, carried.to.clock + id.clock - carried.clock);
    const run = link.runs.find((each) => isIn(id, each));
    if (!run) return null;
    return this.letterBefore(link, link.offsetNow(run.offset + id.clock - run.clock + 1));
  }

  private letterBefore({ now }: Link, offset: number): Y.ID | null {
    const run = [...now.runs].reverse().find((each) => each.offset < offset);
    if (!run) return null;
    return Y.createID(run.client, run.clock + Math.min(offset - run.offset, run.length) - 1);
  }

  private placeAt(link: Link, offset: number): Place | null {
    const id = this.letterBefore(link, Number.isFinite(offset) ? link.offsetNow(offset) : Infinity);
    return id && this.placeAfter(id);
  }

  private placeAfter(id: Y.ID): Place | null {
    const beside = Y.getItem(this.doc.store, id);
    if (!(beside instanceof Y.Item) || !(beside.parent instanceof Y.XmlText)) return null;
    const text = beside.parent;
    if (text._item?.deleted) {
      // Written again since.
      const link = this.texts.get(text);
      const now = link && this.idNow(id, link);
      return now ? this.placeAfter(now) : link ? this.startOf(link.now.line) : null;
    }
    const place = Y.createAbsolutePositionFromRelativePosition(
      new Y.RelativePosition(null, null, id, -1),
      this.doc,
    );
    return place && { text, index: place.index };
  }

  private startOf(line: Y.XmlElement): Place | null {
    if (line._item?.deleted) {
      const redone = this.redone(line._item.id);
      const item = redone && Y.getItem(this.doc.store, redone);
      if (item instanceof Y.Item && item.content instanceof Y.ContentType) {
        const { type } = item.content;
        return isElement(type) ? this.startOf(type) : null;
      }
      const link = this.lines.get(line);
      return link && link.now.line !== line ? this.startOf(link.now.line) : null;
    }
    const first: unknown = line.length ? line.get(0) : null;
    if (first instanceof Y.XmlText) return { text: first, index: 0 };
    const text = new Y.XmlText();
    line.insert(0, [text]);
    return { text, index: 0 };
  }
}

const spanOf = ({ id, length }: Y.Item) => ({ client: id.client, clock: id.clock, length });

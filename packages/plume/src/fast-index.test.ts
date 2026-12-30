import { afterEach, expect, test } from "bun:test";

import { Fragment, Schema, Slice } from "prosemirror-model";
import type { ContentMatch, Node as PMNode } from "prosemirror-model";

import {
  changeBetween,
  childStart,
  forgetChanges,
  installFastIndex,
  uninstallFastIndex,
} from "./fast-index";

// A content expression with several states, so a memo kept for the wrong state or chunk shows.
const schema = new Schema({
  nodes: {
    doc: { content: "title (para | rule para)* rule?" },
    title: { content: "text*" },
    para: { content: "text*" },
    rule: {},
    text: {},
  },
});

let seed = 7;
const random = (below: number) => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed % below;
};

const text = (length: number) => (length ? schema.text("x".repeat(length)) : null);

// Content that mostly matches, so matching goes on past the first chunks.
function nodes(count: number): PMNode[] {
  const made = [schema.nodes.title!.create(null, text(3))];
  while (made.length < count) {
    const rule = made[made.length - 1]!.type !== schema.nodes.rule && random(5) === 0;
    made.push(
      rule ? schema.nodes.rule!.create() : schema.nodes.para!.create(null, text(random(6))),
    );
  }
  return made;
}

// What typing does to a block, or now and then a block of another type.
function replacement(old: PMNode): PMNode {
  const roll = random(8);
  if (roll === 0) return schema.nodes.rule!.create();
  if (roll === 1) return schema.nodes.title!.create(null, text(2));
  if (old.isLeaf) return schema.nodes.para!.create(null, text(1));
  return old.type.create(null, text(1 + random(9)));
}

// `findIndex` is internal to ProseMirror's types.
type Indexed = { findIndex(pos: number, round?: number): { index: number; offset: number } };

afterEach(() => installFastIndex());

// A wrong answer at a child's edge would put a caret, or an edit, in the neighbouring block.
test("findIndex and matchFragment answer what ProseMirror's walks answer, through typing", () => {
  installFastIndex();
  const start = schema.nodes.doc!.contentMatch;
  const states: ContentMatch[] = [start, start.matchType(schema.nodes.title!)!];
  type Query =
    { at: Fragment; pos: number } | { at: Fragment; state: number; from: number; to: number };
  const ask = (query: Query) => {
    if ("pos" in query) {
      // ProseMirror takes no rounding argument here; one passed is ignored by both.
      const { index, offset } = (query.at as unknown as Indexed).findIndex(query.pos, 1);
      return `${index}:${offset}`;
    }
    return states[query.state]!.matchFragment(query.at, query.from, query.to);
  };
  const queries: Query[] = [];
  const fast: unknown[] = [];
  let fragment = Fragment.from(nodes(700));
  for (let step = 0; step < 60; step++) {
    const at = fragment;
    const asked: Query[] = [0, 1, at.size - 1, at.size].map((pos) => ({ at, pos }));
    for (let index = 0, pos = 0; index < at.childCount; pos += at.child(index++).nodeSize) {
      if (random(30) === 0) asked.push({ at, pos }, { at, pos: pos + 1 }, { at, pos: pos - 1 });
    }
    for (let count = 0; count < 40; count++) asked.push({ at, pos: random(at.size + 1) });
    for (let count = 0; count < 20; count++) {
      const state = random(states.length);
      const from = state === 0 ? 0 : random(at.childCount);
      // Ends on chunk edges too, where a memo that ends a child early would show.
      const to = random(2) ? from + random(at.childCount - from + 1) : 64 * (1 + random(10));
      asked.push({ at, state, from, to: Math.min(to, at.childCount) });
    }
    // Asked while typing goes on, so each fragment's table and matches come from the last's.
    for (const query of asked) {
      if ("pos" in query && (query.pos < 0 || query.pos > at.size)) continue;
      queries.push(query);
      fast.push(ask(query));
    }
    const index = random(at.childCount);
    fragment = at.replaceChild(index, replacement(at.child(index)));
  }

  uninstallFastIndex();
  const walked = queries.map(ask);
  const differ = queries.filter((_, index) => fast[index] !== walked[index]);
  expect(differ).toEqual([]);
  expect(fast.filter((answer) => answer === null).length).toBeGreaterThan(10);
  expect(fast.filter((answer) => answer && typeof answer === "object").length).toBeGreaterThan(100);
  const outside = fragment as unknown as Indexed;
  expect(() => outside.findIndex(fragment.size + 1)).toThrow(RangeError);
  installFastIndex();
  expect(() => outside.findIndex(fragment.size + 1)).toThrow(RangeError);
});

const blocks = new Schema({
  nodes: {
    doc: { content: "(para | list | rule)+ foot*" },
    para: { content: "text*" },
    list: { content: "item+" },
    item: { content: "para (para | list)*" },
    rule: {},
    foot: { content: "text*" },
    text: {},
  },
});

// Splits, joins, deletions and pastes, refused ones among them: a change ProseMirror would not make, or
// would make otherwise, is a document that differs between the phone and the web.
test("replace makes the documents ProseMirror makes, and refuses what it refuses", () => {
  const { doc, para, list, item, rule, foot } = blocks.nodes;
  const words = (length: number) => (length ? blocks.text("y".repeat(length)) : null);
  const block = (): PMNode => {
    const roll = random(9);
    if (roll === 0) return rule!.create();
    if (roll > 2) return para!.create(null, words(random(5)));
    const items = Array.from({ length: 1 + random(3) }, () =>
      item!.create(null, [para!.create(null, words(random(4))), para!.create(null, words(2))]),
    );
    return list!.create(null, items);
  };
  let before = doc!.create(
    null,
    Array.from({ length: 500 }, block).concat([foot!.create(null, words(3)), foot!.create()]),
  );
  // As one undone or pasted: a cut of this document, open at either side or not.
  const slice = (from: PMNode) => {
    const roll = random(6);
    if (roll < 2) return Slice.empty;
    if (roll === 2) return new Slice(Fragment.from([para!.create(), para!.create()]), 1, 1);
    if (roll === 3) return new Slice(Fragment.from(foot!.create()), 0, 0);
    const at = random(from.content.size - 60);
    return from.slice(at, at + random(50));
  };
  const outcome = (run: () => PMNode) => {
    try {
      return run();
    } catch (error) {
      return `${(error as Error).name}: ${(error as Error).message}`;
    }
  };
  let refused = 0;
  let made = 0;
  let known = 0;
  for (let step = 0; step < 3000; step++) {
    const { size } = before.content;
    const near = random(12) === 0 ? random(2) * size : random(size + 1);
    const from = Math.min(size, near);
    const to = Math.min(size, from + random(random(4) ? 12 : 200));
    const inserted = slice(before);
    installFastIndex();
    const fast = outcome(() => before.replace(from, to, inserted));
    const change = typeof fast === "string" ? null : changeBetween(before.content, fast.content);
    uninstallFastIndex();
    const plain = outcome(() => before.replace(from, to, inserted));
    if (typeof plain === "string" || typeof fast === "string") {
      expect(fast).toBe(plain);
      refused++;
      continue;
    }
    made++;
    if (!fast.eq(plain) || fast.content.size !== plain.content.size)
      throw new Error(`Step ${step}: ${from} to ${to} with ${inserted}`);
    if (change) {
      known++;
      const old = before.content.content;
      const now = fast.content.content;
      expect(old.slice(0, change.start).every((node, at) => node === now[at])).toBe(true);
      expect(old.length - change.oldEnd).toBe(now.length - change.newEnd);
      expect(old.slice(change.oldEnd).every((node, at) => node === now[change.newEnd + at])).toBe(
        true,
      );
    }
    // The table that came from the last one's.
    let pos = 0;
    const wrong = fast.content.content.filter((node, index) => {
      const isWrong = childStart(fast.content, index) !== pos;
      pos += node.nodeSize;
      return isWrong;
    });
    expect(wrong).toEqual([]);
    const [start, end] = [random(size), random(size)].sort((a, b) => a - b) as [number, number];
    const cuts = [
      [start, end],
      [from, to],
      [start, size],
      [0, end],
    ] as const;
    const plainCuts = cuts.map(([a, b]) => before.content.cut(a, b));
    installFastIndex();
    cuts.forEach(([a, b], at) => {
      const cut = before.content.cut(a, b);
      if (!cut.eq(plainCuts[at]!) || cut.size !== plainCuts[at]!.size)
        throw new Error(`Step ${step}: cut ${a} to ${b}`);
    });
    uninstallFastIndex();
    const until = random(fast.childCount + 1);
    const state = doc!.contentMatch;
    const plainly = state.matchFragment(fast.content, 0, until);
    installFastIndex();
    expect(state.matchFragment(fast.content, 0, until)).toBe(plainly);
    // Kept long enough for tables, and short enough to stay a test.
    if (fast.childCount > 300 && fast.childCount < 900) before = fast;
  }
  expect(refused).toBeGreaterThan(50);
  expect(made).toBeGreaterThan(400);
  expect(known).toBeGreaterThan(400);
});

test("changes made one after another are told as one, until they are let go of", () => {
  installFastIndex();
  const { doc, para } = blocks.nodes;
  const line = () => para!.create(null, blocks.text("line"));
  for (let round = 0; round < 200; round++) {
    const first = doc!.create(null, Array.from({ length: 300 }, line));
    let last = first;
    for (let step = 0; step < 1 + random(5); step++) {
      const at = random(last.childCount - 3) * 6;
      last = random(2)
        ? last.replace(at, at + 6 * random(3), new Slice(Fragment.from([line(), line()]), 0, 0))
        : last.replace(at + 1, at + 7, Slice.empty);
    }
    const change = changeBetween(first.content, last.content)!;
    const old = first.content.content;
    const now = last.content.content;
    expect(old.slice(0, change.start)).toEqual(now.slice(0, change.start));
    for (let at = 0; at < change.start; at++) if (old[at] !== now[at]) throw new Error("start");
    expect(old.length - change.oldEnd).toBe(now.length - change.newEnd);
    for (let at = 1; at <= old.length - change.oldEnd; at++)
      if (old.at(-at) !== now.at(-at)) throw new Error("end");
    forgetChanges();
    expect(changeBetween(first.content, last.content)).toBeNull();
  }
});

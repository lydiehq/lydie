import { afterEach, expect, test } from "bun:test";

import { Fragment, Schema } from "prosemirror-model";
import type { ContentMatch, Node as PMNode } from "prosemirror-model";

import { installFastIndex, uninstallFastIndex } from "./fast-index";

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

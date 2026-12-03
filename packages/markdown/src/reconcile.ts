// Reconciling a file that changed on disk with the document open in the editor (spike S2).
//
//   ours   = save(base, editor document)        the editor's state, spliced onto the base text
//   merged = merge3(base, ours, disk)           line diff3, word-level retry on conflicts
//   steps  = blockDiff(editor document, parse(merged))
//
// `steps` are ProseMirror replace steps against the editor's current document, touching only the
// blocks (and inside them, only the range) that differ, so cursors and block ids elsewhere survive.
import { Fragment, Slice } from "prosemirror-model";
import type { Node } from "prosemirror-model";

import { align } from "./align";
import type { Properties } from "./frontmatter";
import { merge3 } from "./merge";
import type { TextConflict } from "./merge";
import { fingerprint, importDoc, normalizeForMarkdown } from "./normalize";
import type { DocInput } from "./normalize";
import { parse } from "./parse";
import type { ParseResult } from "./parse";
import { save } from "./save";
import { schema } from "./schema";

export type ReplaceStepJSON = {
  // Positions in the editor's current document.
  from: number;
  to: number;
  // `Slice.toJSON()` in the Lydie schema: apply with `tr.replace(from, to, Slice.fromJSON(schema, slice))`.
  slice: ReturnType<Slice["toJSON"]>;
};

export type ReconcileInput = {
  // The last agreed version (LCA) of the file, as source or parse.
  base: ParseResult | string;
  // What is on disk now.
  disk: string;
  // The editor's current document (any schema with the Lydie names, or JSON).
  doc: DocInput;
  // The editor's current properties; omit if the editor does not edit frontmatter.
  properties?: Properties | null;
};

export type ReconcileResult =
  | {
      status: "clean";
      // The merged file. Write it to disk if it differs from `disk`; it is the new base.
      source: string;
      parse: ParseResult;
      // Steps that turn the editor's document into `parse.doc`, in descending position order, so
      // applying them one after another in the given order keeps positions valid.
      steps: ReplaceStepJSON[];
      properties: Properties | null;
    }
  | {
      status: "conflict";
      conflicts: TextConflict[];
      // The merge with git-style markers (`<<<<<<< editor` / `=======` / `>>>>>>> disk`).
      marked: string;
      // The editor's state serialised onto the base, for a conflict UI.
      ours: string;
    };

export function reconcile(input: ReconcileInput): ReconcileResult {
  const base = typeof input.base === "string" ? parse(input.base) : input.base;
  const current = importDoc(input.doc);
  const ours = save({ original: base, doc: current, properties: input.properties }).source;
  const merged = merge3(base.source, ours, input.disk);
  if (!merged.clean)
    return { status: "conflict", conflicts: merged.conflicts, marked: merged.marked, ours };
  const result = parse(merged.text);
  return {
    status: "clean",
    source: merged.text,
    parse: result,
    steps: diffDocs(current, result.doc),
    properties: result.properties,
  };
}

function isEmptyParagraph(node: Node): boolean {
  return node.type === schema.nodes.paragraph && node.childCount === 0;
}

function blockFingerprint(node: Node): string {
  return fingerprint(normalizeForMarkdown(schema.nodes.doc.create(null, node)).firstChild!);
}

// Replaces the nodes between two positions of one parent. Closed on both sides, so ProseMirror puts
// the nodes exactly there: a slice cut open inside a list or table is fitted in wherever it goes.
type Edit = { from: number; to: number; nodes: Node[] };

// Replace steps turning `current` into `next`, block by block. Empty paragraphs in the editor
// (which Markdown cannot hold) are left alone.
export function diffDocs(current: Node, next: Node): ReplaceStepJSON[] {
  const cur: Placed[] = [];
  current.forEach((node, pos) => {
    if (!isEmptyParagraph(node)) cur.push({ node, pos });
  });
  const nxt: Node[] = [];
  next.forEach((c) => {
    if (!isEmptyParagraph(c)) nxt.push(c);
  });
  // Last one first, by order and not by position: an insertion and the replacement of the block
  // after it start at the same position, and the insertion has to come second.
  return diffNodes(cur, nxt, 0, blockFingerprint, diffBlock)
    .reverse()
    .map(({ from, to, nodes }) => ({
      from,
      to,
      slice: new Slice(Fragment.fromArray(nodes), 0, 0).toJSON(),
    }));
}

type Placed = { node: Node; pos: number };

// The edits turning the siblings `cur` into `nxt`, in document order. `start` is where the first
// one goes when there are none before it.
function diffNodes(
  cur: Placed[],
  nxt: Node[],
  start: number,
  key: (node: Node) => string,
  change: (a: Node, b: Node, pos: number) => Edit[],
): Edit[] {
  const ops = align(
    cur.map((c) => key(c.node)),
    nxt.map(key),
    cur.map((c) => c.node.type.name),
    nxt.map((n) => n.type.name),
  );
  const edits: Edit[] = [];
  // Position right after the last kept/changed node, where insertions go.
  let cursor = start;
  let hunk: Edit | null = null;
  for (const op of ops) {
    if (op.kind === "insert") {
      if (!hunk) edits.push((hunk = { from: cursor, to: cursor, nodes: [] }));
      hunk.nodes.push(nxt[op.b]!);
      continue;
    }
    const { node, pos } = cur[op.a]!;
    cursor = pos + node.nodeSize;
    if (op.kind === "delete") {
      if (!hunk) edits.push((hunk = { from: pos, to: pos, nodes: [] }));
      hunk.to = cursor;
    } else {
      hunk = null;
      if (op.kind === "change") edits.push(...change(node, nxt[op.b]!, pos));
    }
  }
  return edits;
}

// The narrowest edits inside one block, or the whole block when those don't give exactly `b`.
function diffBlock(a: Node, b: Node, pos: number): Edit[] {
  const edits = diffNode(a, b, pos);
  return a.sameMarkup(b) && !givesExactly(a, b, pos, edits) ? [whole(a, b, pos)] : edits;
}

const whole = (a: Node, b: Node, pos: number): Edit => ({
  from: pos,
  to: pos + a.nodeSize,
  nodes: [b],
});

function diffNode(a: Node, b: Node, pos: number): Edit[] {
  if (!a.sameMarkup(b)) return [whole(a, b, pos)];
  if (a.inlineContent) return diffInline(a, b, pos);
  const children: Placed[] = [];
  a.forEach((node, offset) => children.push({ node, pos: pos + 1 + offset }));
  return diffNodes(children, b.children as Node[], pos + 1, fingerprint, diffNode);
}

function diffInline(a: Node, b: Node, pos: number): Edit[] {
  const start = a.content.findDiffStart(b.content);
  if (start === null) return [];
  const end = a.content.findDiffEnd(b.content)!;
  const overlap = Math.max(0, start - Math.min(end.a, end.b));
  // Inline math has text of its own: a difference inside it takes the whole formula.
  const before = (node: Node, at: number) => {
    const $at = node.resolve(at);
    return $at.depth ? $at.before(1) : at;
  };
  const after = (node: Node, at: number) => {
    const $at = node.resolve(at);
    return $at.depth ? $at.after(1) : at;
  };
  const from = Math.min(before(a, start), before(b, start));
  const nodes: Node[] = [];
  b.content.cut(from, after(b, end.b + overlap)).forEach((node) => void nodes.push(node));
  return [{ from: pos + 1 + from, to: pos + 1 + after(a, end.a + overlap), nodes }];
}

function givesExactly(a: Node, b: Node, pos: number, edits: Edit[]): boolean {
  let node = a;
  try {
    for (const { from, to, nodes } of [...edits].reverse()) {
      const slice = new Slice(Fragment.fromArray(nodes), 0, 0);
      node = node.replace(from - pos - 1, to - pos - 1, slice);
    }
  } catch {
    // A state in between that the schema does not allow.
    return false;
  }
  return node.eq(b);
}

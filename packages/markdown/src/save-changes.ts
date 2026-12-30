import { Fragment } from "prosemirror-model";
import type { Node } from "prosemirror-model";

import type { Properties } from "./frontmatter";
import { importDoc, importedOver } from "./normalize";
import type { ParseResult } from "./parse";
import { save } from "./save";
import type { SaveResult } from "./save";
import { schema } from "./schema";

// Top-level nodes `from` to `to` (indexes into the earlier document, `to` exclusive) replaced by
// `nodes` as ProseMirror JSON; in order, not overlapping. What Plume's `Session.changes()` gives.
export type BlockReplacement = { from: number; to: number; nodes: readonly unknown[] };

// The earlier document with the replacements made. Every block they leave alone is the same node
// object, so what `save` remembers of it (its conversion, normal form, fingerprint) is used again.
export function applyChanges(doc: Node, replacements: readonly BlockReplacement[]): Node {
  const previous = importDoc(doc);
  const block = (json: unknown) => importDoc(json as Parameters<typeof importDoc>[0]);
  const check = ({ from, to }: BlockReplacement, at: number) => {
    if (from < at || to < from || to > previous.childCount) {
      throw new RangeError(`@lydie/markdown: replacement ${from}–${to} does not fit`);
    }
  };
  // The usual save after typing, one block for one: building a long document's fragment again
  // costs a pass over every block where there is no JIT.
  const only = replacements.length === 1 ? replacements[0]! : null;
  if (only && only.to === only.from + 1 && only.nodes.length === 1) {
    check(only, 0);
    const json = only.nodes[0];
    const made = importedOver(previous.child(only.from), json) ?? block(json);
    return previous.copy(previous.content.replaceChild(only.from, made));
  }
  const children: Node[] = [];
  let at = 0;
  for (const replacement of replacements) {
    check(replacement, at);
    for (; at < replacement.from; at++) children.push(previous.child(at));
    for (const node of replacement.nodes) children.push(block(node));
    at = replacement.to;
  }
  for (; at < previous.childCount; at++) children.push(previous.child(at));
  return schema.nodes.doc.create(previous.attrs, Fragment.fromArray(children));
}

export type SaveChangesInput = {
  // The parse of the text last written (the last save's `parse`, or the opened text's).
  original: ParseResult;
  // The edited document as it was at that save (this function's last `doc`, or the opened
  // text's `parse.doc`), and what changed in it since.
  doc: Node;
  replacements: readonly BlockReplacement[];
  properties?: Properties | null;
};

// `save` for a host that has only the changed blocks: the same result as `save` given the whole
// edited document, and the edited document for the next call.
export function saveChanges(input: SaveChangesInput): SaveResult & { doc: Node } {
  const doc = applyChanges(input.doc, input.replacements);
  return { ...save({ original: input.original, doc, properties: input.properties }), doc };
}

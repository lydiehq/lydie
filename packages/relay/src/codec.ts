// The page body is one XmlFragment in the editor's schema. `@lydie/markdown`'s schema has the same
// node names but differs in a few places (`image` is inline there and a block in the editor;
// `callout.fold` is "+"/"-" there and "open"/"closed" in the editor). What the editor's schema
// cannot hold becomes rawBlock/rawInline (verbatim Markdown), so a write never loses text.
import { getLydieSchema } from "@lydie/editor/schema";
import {
  importDoc,
  parse,
  reconcile,
  save,
  schema as markdownSchema,
  serialize,
  type TextConflict,
} from "@lydie/markdown";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import type { Node, NodeType, Schema } from "prosemirror-model";
import { Slice } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import * as Y from "yjs";

import { writeBlocks } from "./around.ts";
import { unknownIn } from "./unfit.ts";

export const FIELD = "default";

type JsonNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  text?: string;
};

let editor: Schema | undefined;
export function editorSchema(): Schema {
  editor ??= getLydieSchema() as unknown as Schema;
  return editor;
}

// A top-level block's identity: the Yjs id of its element, the same on every device and kept for as
// long as the block is edited in place.
export function keyOf(block: unknown): string {
  const { id } = (block as { _item: { id: { client: number; clock: number } } })._item;
  return `${id.client}:${id.clock}`;
}

// `keys`: of the shared blocks that `doc` shows, one for each of its own. `fixed`: of the shared blocks
// that hold something this schema has no name for (a block, a mark, an attribute), or that are not
// complete, with the first reason. `doc` shows such a block in part or not at all, and writing it back
// from `doc` would delete the rest.
export type EditorDoc = { doc: Node; keys: string[]; fixed: Set<string>; unfit: string | null };

// y-tiptap deletes from the document it reads whatever it cannot show, and the deletion is an edit
// like any other, sent to everyone. So it reads a copy, unless `isOwn`: a document nobody else has.
export function readEditorDoc(ydoc: Y.Doc, isOwn = false): EditorDoc {
  if (isOwn) return readOwn(ydoc);
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc));
    return readOwn(copy);
  } finally {
    copy.destroy();
  }
}

function readOwn(ydoc: Y.Doc): EditorDoc {
  const fragment = ydoc.getXmlFragment(FIELD);
  const fixed = new Set<string>();
  let unfit: string | null = null;
  const blocks = fragment.toArray();
  for (const block of blocks) {
    const found = unknownIn(block, editorSchema());
    if (!found) continue;
    unfit ??= found;
    fixed.add(keyOf(block));
  }
  const cut = (tr: Y.Transaction) => {
    for (let [type] of tr.changed) {
      if ((type as unknown) === fragment) continue;
      while (type._item && type._item.parent !== fragment) type = type._item.parent as typeof type;
      if (type._item) fixed.add(keyOf(type));
      unfit ??= "a block is not complete";
    }
  };
  ydoc.on("afterTransaction", cut);
  try {
    // Text outside a block, which y-tiptap throws at.
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (!(blocks[i] instanceof Y.XmlElement)) fragment.delete(i);
    }
    const doc = yXmlFragmentToProseMirrorRootNode(fragment, editorSchema()) as unknown as Node;
    const keys = fragment.toArray().map(keyOf);
    if (keys.length < blocks.length) {
      const shown = new Set(keys);
      for (const block of blocks) if (!shown.has(keyOf(block))) fixed.add(keyOf(block));
      unfit ??= "a block is not complete";
    }
    return { doc, keys, fixed, unfit };
  } finally {
    ydoc.off("afterTransaction", cut);
  }
}

const FOLD_TO_MARKDOWN: Record<string, string> = { open: "+", closed: "-", "+": "+", "-": "-" };
const FOLD_TO_EDITOR: Record<string, string> = { "+": "open", "-": "closed" };

// Editor document (JSON or node) → @lydie/markdown's schema.
export function toMarkdownDoc(doc: Node | JsonNode): Node {
  const json = ("toJSON" in doc ? doc.toJSON() : doc) as JsonNode;
  return importDoc(editorJsonToMarkdown(json, null) as never);
}

function editorJsonToMarkdown(node: JsonNode, parent: NodeType | null): JsonNode {
  const type = editorSchema().nodes[node.type];
  let out: JsonNode = { ...node };
  if (node.type === "callout" && node.attrs) {
    const fold = node.attrs.fold;
    out.attrs = {
      ...node.attrs,
      fold: typeof fold === "string" ? (FOLD_TO_MARKDOWN[fold] ?? null) : null,
    };
  }
  if (node.content)
    out.content = node.content.map((child) => editorJsonToMarkdown(child, type ?? null));
  // A block image (editor) is an image alone in a paragraph (Markdown).
  if (node.type === "image" && parent && !parent.inlineContent) {
    out = { type: "paragraph", content: [out] };
  }
  return out;
}

// @lydie/markdown document → editor document. Throws only on a schema bug.
export function toEditorDoc(md: Node): Node {
  const schema = editorSchema();
  const [root] = markdownJsonToEditor(md.toJSON() as JsonNode, schema);
  // The editor's doc needs at least one block, and a body of blank lines (an empty note, or
  // frontmatter followed by blank lines) has none: it reads as the empty paragraph the editor
  // shows for an empty page.
  if (root && !root.content?.length) root.content = [{ type: "paragraph" }];
  const node = schema.nodeFromJSON(root);
  node.check();
  return node;
}

function serializeBlock(json: JsonNode): string {
  return serialize({ type: "doc", content: [json] }).replace(/\n+$/, "");
}

function serializeInline(json: JsonNode): string {
  return serializeBlock({ type: "paragraph", content: [json] });
}

function raw(json: JsonNode, inline: boolean): JsonNode {
  return inline
    ? { type: "rawInline", attrs: { source: serializeInline(json) }, marks: json.marks ?? [] }
    : { type: "rawBlock", attrs: { source: serializeBlock(json) } };
}

// Attributes the editor's node type declares. Non-default Markdown attributes it does not declare
// would be lost, so such nodes become raw Markdown instead.
function fitAttrs(
  json: JsonNode,
  type: NodeType,
): { attrs: Record<string, unknown>; lossy: boolean } {
  const declared = type.spec.attrs ?? {};
  const attrs: Record<string, unknown> = {};
  let lossy = false;
  const mdDefaults = markdownSchema.nodes[json.type]?.spec.attrs ?? {};
  for (const [key, value] of Object.entries(json.attrs ?? {})) {
    if (Object.hasOwn(declared, key)) attrs[key] = value;
    else if (
      value !== null &&
      value !== undefined &&
      value !== (mdDefaults[key]?.default ?? null)
    ) {
      lossy = true;
    }
  }
  return { attrs, lossy };
}

// Returns one or more editor nodes for one Markdown node (a paragraph holding block images splits).
function markdownJsonToEditor(json: JsonNode, schema: Schema): JsonNode[] {
  if (json.type === "text") return [json];
  const type = schema.nodes[json.type];
  const isInline = markdownSchema.nodes[json.type]?.isInline ?? false;
  if (!type) return [raw(json, isInline)];
  const { attrs, lossy } = fitAttrs(json, type);
  if (lossy) return [raw(json, isInline)];
  if (json.type === "callout" && typeof attrs.fold === "string") {
    attrs.fold = FOLD_TO_EDITOR[attrs.fold] ?? null;
  }
  let content = json.content?.flatMap((child) => markdownJsonToEditor(child, schema));
  // The editor's image is a block: inline images go to rawInline inside text...
  if (type.inlineContent && content && schema.nodes.image && !schema.nodes.image.isInline) {
    const isParagraph = json.type === "paragraph";
    const hasText = content.some((c) => c.type !== "image");
    content = content.map((c) =>
      c.type === "image" && (!isParagraph || hasText) ? raw(markdownImage(c), true) : c,
    );
    // ...and a paragraph made only of images becomes those image blocks.
    if (isParagraph && content.length > 0 && !hasText) {
      return content.map(({ marks: _marks, ...image }) => image);
    }
  }
  const out: JsonNode = { type: json.type };
  if (Object.keys(attrs).length > 0) out.attrs = attrs;
  if (content) out.content = content;
  if (json.marks) out.marks = json.marks;
  return [out];
}

function markdownImage(editorImage: JsonNode): JsonNode {
  return { type: "image", attrs: editorImage.attrs ?? {}, marks: editorImage.marks ?? [] };
}

export type WriteResult =
  | { status: "unchanged"; markdown: string }
  // `merged`: the document had changed since `base`, and both sides are in it.
  | { status: "applied"; markdown: string; merged: boolean; keys: string[] }
  // The document is left as it is; `marked` is the merge with git-style markers.
  | { status: "conflict"; markdown: string; conflicts: TextConflict[]; marked: string }
  // The change is to a block that this schema cannot write back (EditorDoc.fixed): nothing was written.
  | { status: "unfit"; markdown: string; reason: string };

// Properties are kept beside the body, not in it.
function bodyOnly(markdown: string): string {
  const parsed = parse(markdown);
  return parsed.frontmatter ? markdown.slice(parsed.body.from) : markdown;
}

// Applies `markdown` to the document as a minimal change, which keeps every untouched Yjs item, so
// cursors and concurrent edits elsewhere survive. `base` is the Markdown the writer started from:
// what changed in the document since is merged with the write. `previous` is the last Markdown the
// document had; blocks that did not change since keep its bytes.
export function writeMarkdown(
  ydoc: Y.Doc,
  input: { markdown: string; base: string; previous: string },
  origin: unknown,
): WriteResult {
  const next = bodyOnly(input.markdown);
  const read = readEditorDoc(ydoc);
  const currentDoc = toMarkdownDoc(read.doc);
  const current = save({ original: input.previous, doc: currentDoc }).source;
  const base = bodyOnly(input.base);

  if (next === current) return { status: "unchanged", markdown: current };
  const result = reconcile({ base, disk: next, doc: currentDoc });
  if (result.status === "conflict") {
    const { conflicts, marked } = result;
    return { status: "conflict", markdown: current, conflicts, marked };
  }
  const transform = new Transform(currentDoc);
  for (const step of result.steps) {
    transform.replace(step.from, step.to, Slice.fromJSON(markdownSchema, step.slice));
  }
  if (!writeAround(ydoc, read, currentDoc, transform.doc, origin)) {
    if (read.unfit) return { status: "unfit", markdown: current, reason: read.unfit };
    writeEditorDoc(ydoc, toEditorDoc(transform.doc), origin);
  }
  // What the document reads back as, spliced onto the merged text so its formatting is kept.
  const { doc: written, keys } = readEditorDoc(ydoc);
  const markdown = save({ original: result.source, doc: toMarkdownDoc(written) }).source;
  return { status: "applied", markdown, merged: base !== current, keys };
}

// False when nothing was written: the change is to a block that is to stay as it is, or it cannot be
// said which of the shared blocks are which of `current`.
function writeAround(
  ydoc: Y.Doc,
  { keys, fixed }: EditorDoc,
  current: Node,
  target: Node,
  origin: unknown,
): boolean {
  // An empty page still has the paragraph the editor shows, which `current` may not.
  if (keys.length !== current.childCount || (!target.childCount && !fixed.size)) return false;
  const fragment = ydoc.getXmlFragment(FIELD);
  const shown = new Map(keys.map((key, i) => [key, i]));
  const blocks = fragment.toArray().map((block) => {
    const key = keyOf(block);
    return { shown: shown.get(key) ?? null, isFixed: fixed.has(key) };
  });
  const convert = (list: Node[]) =>
    list.length
      ? toEditorDoc(markdownSchema.node("doc", null, list))
      : editorSchema().topNodeType.create();
  return ydoc.transact(() => writeBlocks({ fragment, blocks }, current, target, convert), origin);
}

// Replaces the document's content with `target` as a minimal change.
export function writeEditorDoc(ydoc: Y.Doc, target: Node, origin: unknown): void {
  ydoc.transact(() => {
    updateYFragment(ydoc, ydoc.getXmlFragment(FIELD), target as never, {
      mapping: new Map(),
      isOMark: new Map(),
    });
  }, origin);
}

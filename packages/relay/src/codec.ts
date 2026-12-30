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

// `unfit`: why `doc` is not all of the shared document (a block, mark or attribute this schema does
// not have, or a container left empty), or null. Writing `doc` back would then delete the rest.
export type EditorDoc = { doc: Node; unfit: string | null };

// y-tiptap deletes from the document it reads whatever it cannot show, and the deletion is an edit
// like any other, sent to everyone. So it reads a copy, and a deletion there says what is unfit.
export function readEditorDoc(ydoc: Y.Doc): EditorDoc {
  return editorDocFromState(Y.encodeStateAsUpdate(ydoc));
}

export function editorDocFromState(state: Uint8Array): EditorDoc {
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, state);
    const fragment = copy.getXmlFragment(FIELD);
    let unfit = unknownIn(fragment, editorSchema());
    copy.on("update", () => (unfit ??= "a block is not complete"));
    const doc = yXmlFragmentToProseMirrorRootNode(fragment, editorSchema()) as unknown as Node;
    return { doc, unfit };
  } finally {
    copy.destroy();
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
  | { status: "applied"; markdown: string; merged: boolean }
  // The document is left as it is; `marked` is the merge with git-style markers.
  | { status: "conflict"; markdown: string; conflicts: TextConflict[]; marked: string }
  // The document holds what this schema cannot write back (EditorDoc.unfit): nothing was written.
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
  const { doc: editorDoc, unfit } = readEditorDoc(ydoc);
  const currentDoc = toMarkdownDoc(editorDoc);
  const current = save({ original: input.previous, doc: currentDoc }).source;
  const base = bodyOnly(input.base);

  if (next === current) return { status: "unchanged", markdown: current };
  if (unfit) return { status: "unfit", markdown: current, reason: unfit };
  const result = reconcile({ base, disk: next, doc: currentDoc });
  if (result.status === "conflict") {
    const { conflicts, marked } = result;
    return { status: "conflict", markdown: current, conflicts, marked };
  }
  const transform = new Transform(currentDoc);
  for (const step of result.steps) {
    transform.replace(step.from, step.to, Slice.fromJSON(markdownSchema, step.slice));
  }
  writeEditorDoc(ydoc, toEditorDoc(transform.doc), origin);
  // What the document reads back as, spliced onto the merged text so its formatting is kept.
  const doc = toMarkdownDoc(readEditorDoc(ydoc).doc);
  const markdown = save({ original: result.source, doc }).source;
  return { status: "applied", markdown, merged: base !== current };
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

// HTML into a Lydie document through the editor's own parse rules (what pasting does), for
// importers and the web clipper. Needs a DOM when called (the browser, happy-dom in tests); the
// module itself touches no DOM.
import { serialize } from "@lydie/markdown";
import type { JSONContent } from "@tiptap/core";
import { DOMParser } from "@tiptap/pm/model";

import { IMAGE_MARK, normalizeHtml } from "./html-normalize";
import type { ImageRef } from "./html-normalize";
import { getLydieSchema } from "./schema";

export function parseHtml(node: Node): JSONContent {
  return DOMParser.fromSchema(getLydieSchema()).parse(node).toJSON() as JSONContent;
}

type Mark = NonNullable<JSONContent["marks"]>[number];

function imageNode(ref: ImageRef, marks: Mark[] | undefined): JSONContent {
  return { type: "image", attrs: { ...ref }, ...(marks?.length ? { marks } : {}) };
}

// The placeholders normalizeHtml left for images, back as inline images with the marks their
// text had (a link around an image makes `[![alt](src)](href)`). In code, the alt text.
function restoreImages(text: JSONContent, refs: ImageRef[], literal: boolean): JSONContent[] {
  const value = text.text ?? "";
  if (!value.includes("\ue000")) return [text];
  const out: JSONContent[] = [];
  let last = 0;
  const push = (piece: string) => {
    if (piece) out.push({ ...text, text: piece });
  };
  for (const match of value.matchAll(IMAGE_MARK)) {
    const ref = refs[Number(match[1])];
    push(value.slice(last, match.index));
    if (ref && !literal) out.push(imageNode(ref, text.marks));
    else if (ref) push(ref.alt);
    last = (match.index ?? 0) + match[0].length;
  }
  push(value.slice(last));
  return out;
}

const SPANNING = new Set(["bold", "italic", "strike", "highlight"]);

function hasMark(node: JSONContent | undefined, type: string): boolean {
  return !!node?.marks?.some((mark) => mark.type === type);
}

// `<mark>a</mark> <mark>b</mark>` is one highlight to a reader, but `==a== ==b==` in Markdown.
function bridgeMarks(content: JSONContent[]): JSONContent[] {
  return content.map((node, index) => {
    if (node.type !== "text" || (node.text ?? "").trim()) return node;
    const before = content[index - 1];
    const after = content[index + 1];
    const add = [...SPANNING].filter(
      (type) => hasMark(before, type) && hasMark(after, type) && !hasMark(node, type),
    );
    return add.length
      ? { ...node, marks: [...(node.marks ?? []), ...add.map((type) => ({ type }))] }
      : node;
  });
}

function finish(node: JSONContent, refs: ImageRef[]): JSONContent {
  if (!node.content) return node;
  const literal =
    node.type === "codeBlock" || node.type === "mathInline" || node.type === "mathBlock";
  let content = node.content.flatMap((child) =>
    child.type === "text" ? restoreImages(child, refs, literal) : [finish(child, refs)],
  );
  if (node.type === "mathInline") {
    content = content.map((child) => ({ ...child, text: (child.text ?? "").trim() }));
  }
  if (!literal) content = bridgeMarks(content);
  // The editor's images are blocks; Markdown's are inline (LYD-156). One among blocks goes in a
  // paragraph of its own, which is what `![](src)` on its own line reads back as.
  content = content.map((child) =>
    child.type === "image" && node.type !== "paragraph" && node.type !== "heading"
      ? { type: "paragraph", content: [child] }
      : child,
  );
  return { ...node, content };
}

// HTML as Lydie Markdown. Web markup Lydie has no rule for (MathML, Defuddle's footnotes and
// callouts, <details>, embeds, spanned tables) is rewritten first (html-normalize.ts).
export function htmlToMarkdown(html: string): string {
  // A template's content is inert: nothing loads (iframes, images) while it is rewritten.
  const template = document.createElement("template");
  template.innerHTML = html;
  const root = template.content;
  const refs = normalizeHtml(root);
  return serialize(finish(parseHtml(root), refs) as { type: string });
}

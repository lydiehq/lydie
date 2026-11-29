// HTML into a Lydie document through the editor's own parse rules (what pasting does), for
// importers and the web clipper. Takes a DOM node (or HTML, parsed with the global DOMParser), so it
// runs wherever a DOM does (the browser, happy-dom in tests); the module itself touches no DOM.
import { serialize } from "@lydie/markdown";
import type { JSONContent } from "@tiptap/core";
import { DOMParser } from "@tiptap/pm/model";

import { getLydieSchema } from "./schema";

export function parseHtml(node: Node): JSONContent {
  return DOMParser.fromSchema(getLydieSchema()).parse(node).toJSON() as JSONContent;
}

// The editor's images are blocks; Markdown's are inline (LYD-156). An image among blocks goes in a
// paragraph of its own, which is what `![](src)` on its own line reads back as.
function inlineImages(node: JSONContent): JSONContent {
  if (!node.content) return node;
  const content = node.content.map((child) =>
    child.type === "image" && node.type !== "paragraph"
      ? { type: "paragraph", content: [child] }
      : inlineImages(child),
  );
  return { ...node, content };
}

// HTML as Lydie Markdown.
export function htmlToMarkdown(html: string): string {
  const dom = new globalThis.DOMParser().parseFromString(html, "text/html");
  return serialize(inlineImages(parseHtml(dom.body)) as { type: string });
}

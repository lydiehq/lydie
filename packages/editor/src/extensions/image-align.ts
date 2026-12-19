// Where an image block sits in its column: an `image`'s alt text or an image embed's alias says
// it, as Obsidian's snippets read it (`![[pic.png|right|300]]`); nothing says left.
import {
  joinImageAlt,
  readImageAlias,
  splitImageAlt,
  writeImageAlias,
} from "@lydie/markdown/image-size";
import type { ImageAlign } from "@lydie/markdown/image-size";
import type { Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";

import { embedSource } from "./embed";
import type { EmbedAttrs } from "./embed";
import { parseWikiLink } from "./wiki-link";

// An embed may hold its whole source in `target` (stored before the split); read it as written.
function embedAttrs(node: Node) {
  return parseWikiLink(embedSource(node.attrs as EmbedAttrs));
}

// The node's alignment, or undefined for a node that is no image (an embed is taken as one: the
// caller knows whether it shows a picture).
export function imageAlignOf(node: Node): ImageAlign | undefined {
  if (node.type.name === "image")
    return splitImageAlt(node.attrs.alt as string | null).align ?? "left";
  if (node.type.name === "embed") return readImageAlias(embedAttrs(node).alias).align ?? "left";
  return undefined;
}

// Sets the alignment of the image at `pos` on `tr`; false when there is none there.
export function setImageAlign(tr: Transaction, pos: number, align: ImageAlign): boolean {
  const node = tr.doc.nodeAt(pos);
  if (!node) return false;
  const next = align === "left" ? null : align;
  if (node.type.name === "image") {
    const alt = joinImageAlt({ ...splitImageAlt(node.attrs.alt as string | null), align: next });
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, alt: alt || null });
    return true;
  }
  if (node.type.name === "embed") {
    const attrs = embedAttrs(node);
    const alias = writeImageAlias({ ...readImageAlias(attrs.alias), align: next });
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs, alias });
    return true;
  }
  return false;
}

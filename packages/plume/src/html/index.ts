import type { Schema, Slice } from "prosemirror-model";

import { readHTML } from "./read";
import { writeHTML } from "./write";

export { readHTML } from "./read";
export { writeHTML } from "./write";
export { parseHTMLTree } from "./parse";
export type { HTMLElement, HTMLNode } from "./parse";

// The `parseHTML` and `toHTML` hooks of a preset or session, for hosts without a DOM.
export function htmlClipboard(schema: Schema) {
  return {
    parseHTML: (html: string): Slice | null => {
      const slice = readHTML(html, schema);
      return slice.size ? slice : null;
    },
    toHTML: (slice: Slice): string => writeHTML(slice.content),
  };
}

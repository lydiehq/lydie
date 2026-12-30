import type { Schema, Slice } from "prosemirror-model";

import type { Definition } from "../definition/format";
import { namesIn } from "../definition/load";
import { namesOf } from "../names";
import type { Names } from "../names";
import { readHTML } from "./read";
import { writeHTML } from "./write";

export { readHTML } from "./read";
export { writeHTML } from "./write";
export { parseHTMLTree } from "./parse";
export type { HTMLElement, HTMLNode } from "./parse";

// The `parseHTML` and `toHTML` hooks of a preset or session, for hosts without a DOM. Without a
// definition, for the nodes of the ones loaded on the schema.
export function htmlClipboard(
  schema: Schema,
  definition?: Pick<Definition, "roles" | "blocks" | "toggle">,
) {
  const own = definition && namesIn(definition);
  const names = (): Names => own ?? namesOf(schema);
  return {
    parseHTML: (html: string): Slice | null => {
      const slice = readHTML(html, schema, names());
      return slice.size ? slice : null;
    },
    toHTML: (slice: Slice): string => writeHTML(slice.content, names()),
  };
}

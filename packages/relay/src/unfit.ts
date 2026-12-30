import type { Schema } from "prosemirror-model";
import * as Y from "yjs";

type Declared = Record<string, unknown> | undefined;

const undeclared = (values: object, declared: Declared) =>
  Object.keys(values).find((key) => !Object.hasOwn(declared ?? {}, key));

// y-tiptap adds a hash to the name of a mark that can overlap itself.
const markName = (key: string) => /^(.*)--[a-zA-Z0-9+/=]{8}$/.exec(key)?.[1] ?? key;

function inText(text: Y.XmlText, schema: Schema): string | null {
  for (const { insert, attributes } of text.toDelta() as Array<{
    insert: unknown;
    attributes?: Record<string, object | null>;
  }>) {
    if (typeof insert !== "string") return "text holds an embedded object";
    for (const [key, value] of Object.entries(attributes ?? {})) {
      const name = markName(key);
      const mark = schema.marks[name];
      if (!mark) return `no mark "${name}"`;
      const attribute = undeclared(value ?? {}, mark.spec.attrs);
      if (attribute) return `mark "${name}" has no attribute "${attribute}"`;
    }
  }
  return null;
}

// The first thing in shared content that the schema has no name for, or null. Writing the
// document back without it would delete it for everyone.
export function unknownIn(parent: Y.XmlFragment | Y.XmlElement, schema: Schema): string | null {
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlText) {
      const found = inText(child, schema);
      if (found) return found;
    } else if (child instanceof Y.XmlElement) {
      const type = schema.nodes[child.nodeName];
      if (!type) return `no block "${child.nodeName}"`;
      const attribute = undeclared(child.getAttributes(), type.spec.attrs);
      if (attribute) return `"${child.nodeName}" has no attribute "${attribute}"`;
      const found = unknownIn(child, schema);
      if (found) return found;
    } else return "something that is neither a block nor text";
  }
  return null;
}

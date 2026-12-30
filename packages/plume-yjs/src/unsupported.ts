import type { Schema } from "prosemirror-model";
import * as Y from "yjs";

import { yattr2markname } from "./y-tiptap/lib/utils/conversion/yattr2markname";

type Values = Record<string, unknown>;

// What an attribute set holds that `known` has no place for. An attribute set to null is the
// same as none: y-prosemirror writes no null.
function unknownAttribute(values: Values, known: Values | undefined): string | null {
  for (const name in values) {
    if (
      values[name] !== null &&
      values[name] !== undefined &&
      !(known && Object.hasOwn(known, name))
    )
      return name;
  }
  return null;
}

// What in a Yjs element the schema has no place for, in words, or null. Writing the converted
// node back would drop it. Conversion itself reports the rest (an unknown node or mark, content
// that does not fit): this finds what it passes over in silence, attributes above all.
// `known`: elements found to hold nothing of the kind, passed over and added to.
export function unsupportedIn(
  element: Y.XmlElement,
  schema: Schema,
  known?: WeakSet<object>,
): string | null {
  if (known?.has(element)) return null;
  const name = element.nodeName;
  const type = schema.nodes[name];
  if (!type) return `the schema has no node "${name}"`;
  const attribute = unknownAttribute(element.getAttributes() as Values, type.spec.attrs);
  if (attribute) return `the schema's "${name}" has no attribute "${attribute}"`;
  for (let item = element._start; item !== null; item = item.right) {
    if (item.deleted) continue;
    const child = item.content instanceof Y.ContentType ? item.content.type : null;
    const found =
      child instanceof Y.XmlElement
        ? unsupportedIn(child, schema, known)
        : child instanceof Y.XmlText
          ? unsupportedInText(child, schema)
          : `"${name}" holds something that is neither an element nor text`;
    if (found) return found;
  }
  known?.add(element);
  return null;
}

function unsupportedInText(text: Y.XmlText, schema: Schema): string | null {
  const active = new Map<string, unknown>();
  // Formatting counts where there is text under it: Yjs may keep a mark's ends without any.
  let changed = false;
  for (let item = text._start; item !== null; item = item.right) {
    if (item.deleted) continue;
    const { content } = item;
    if (content instanceof Y.ContentFormat) {
      if (content.value === null) active.delete(content.key);
      else active.set(content.key, content.value);
      changed = true;
    } else if (content instanceof Y.ContentString) {
      if (!changed) continue;
      changed = false;
      for (const [key, value] of active) {
        const name = yattr2markname(key);
        const mark = schema.marks[name];
        if (!mark) return `the schema has no mark "${name}"`;
        const attribute = unknownAttribute((value ?? {}) as Values, mark.spec.attrs);
        if (attribute) return `the schema's mark "${name}" has no attribute "${attribute}"`;
      }
    } else return "text holds an embedded object";
  }
  return null;
}

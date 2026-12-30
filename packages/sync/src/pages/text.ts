// The words of a hosted page, for a person who can no longer open it: one paragraph per block, and
// what an object says (a link's target, a formula) where it stood.
import * as Y from "yjs";

const SAYS = ["target", "latex", "source", "src", "label"];

export function plainText(updates: readonly Uint8Array[]): string {
  const doc = new Y.Doc();
  for (const update of updates) Y.applyUpdate(doc, update);
  const text = wordsOf(doc);
  doc.destroy();
  return text;
}

// The same of a page that is in memory, which takes a small part of the time.
export function wordsOf(doc: Y.Doc): string {
  const blocks: string[] = [];
  const words = (type: Y.XmlElement | Y.XmlText): string => {
    if (type instanceof Y.XmlText) {
      return (type.toDelta() as { insert: unknown }[])
        .map(({ insert }) => (typeof insert === "string" ? insert : ""))
        .join("");
    }
    const attributes = type.getAttributes() as Record<string, unknown>;
    const said = SAYS.map((name) => attributes[name]).find((value) => typeof value === "string");
    return typeof said === "string" ? said : type.nodeName === "hardBreak" ? "\n" : "";
  };
  const visit = (parent: Y.XmlFragment) => {
    const children = parent.toArray() as (Y.XmlElement | Y.XmlText)[];
    const isText = children.some((child) => child instanceof Y.XmlText);
    if (isText) blocks.push(children.map(words).join(""));
    else {
      for (const child of children as Y.XmlElement[]) {
        if (child.length > 0) visit(child);
        else blocks.push(words(child));
      }
    }
  };
  visit(doc.getXmlFragment("default"));
  return blocks
    .map((block) => block.trim())
    .filter(Boolean)
    .join("\n\n");
}

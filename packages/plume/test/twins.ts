import type { Node as PMNode } from "prosemirror-model";

// The nodes that are in the document in more than one place as one object, by name. A Yjs binding tells blocks
// apart by their objects, so there may be none after anything a person does (`copyOf`). Not text: it has
// no element of its own.
export function twinsIn(doc: PMNode): string[] {
  const seen = new Set<PMNode>();
  const twins: string[] = [];
  doc.descendants((node) => {
    if (node.isText) return;
    if (seen.has(node)) twins.push(`${node.type.name} "${node.textContent}"`);
    seen.add(node);
  });
  return twins;
}

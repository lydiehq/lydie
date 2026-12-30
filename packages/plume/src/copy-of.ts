import { Fragment } from "prosemirror-model";
import type { Node as PMNode } from "prosemirror-model";

// The node again as an object of its own, and all in it. A Yjs binding knows blocks by their objects: with one
// object in two places it takes one for the other, and what someone else types in one of them is lost.
// `Node.copy` gives the same object when the content is the same.
export const copyOf = (node: PMNode): PMNode =>
  node.isText ? node : node.type.create(node.attrs, copiesOf(node.content), node.marks);

export const copiesOf = (content: Fragment): Fragment => Fragment.from(content.content.map(copyOf));

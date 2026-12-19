import type { Node } from "prosemirror-model";
import type { XmlFragment } from "yjs";

import type { BindingMetadata } from "./BindingMetadata.js";
import type { TransactionSource } from "./TransactionSource.js";

export type FragmentUpdater = (
  document: TransactionSource,
  fragment: XmlFragment,
  node: Node,
  metadata: BindingMetadata,
) => void;

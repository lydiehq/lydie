import type { Doc, XmlFragment } from "yjs";

import type { ProsemirrorMapping } from "./ProsemirrorMapping.js";

/** What the position helpers read from a binding. */
export interface PositionBinding {
  doc: Doc;
  type: XmlFragment;
  mapping: ProsemirrorMapping;
}

import type { Node } from "prosemirror-model";

import type { YType } from "./YType.js";

/** Maps shared Yjs types to ProseMirror nodes or adjacent text nodes. */
export type ProsemirrorMapping = Map<YType, Node | Node[]>;

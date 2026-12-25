// What the web editor keeps true after every transaction (appendTransaction), as plugins of the
// preset so every surface keeps it too.
import type { Node as PMNode, ResolvedPos, Schema } from "prosemirror-model";
import { Plugin, PluginKey, TextSelection } from "prosemirror-state";

import { isClosed, isToggle } from "./toggles";

// TipTap's TrailingNode as StarterKit sets it up: the document ends in an empty paragraph (the
// schema's default block) whenever its last block is anything else, so there is always a line
// below the last list, table or toggle to type in. Added after any transaction, as TipTap does.
export function trailingParagraph(schema: Schema): Plugin | null {
  const type = schema.topNodeType.contentMatch.defaultType ?? schema.nodes.paragraph;
  if (!type) return null;
  const key = new PluginKey<boolean>("trailingParagraph");
  const wanted = (doc: PMNode) => doc.lastChild?.type !== type;
  return new Plugin({
    key,
    state: {
      init: (_config, state) => wanted(state.doc),
      apply: (tr, value) => (tr.docChanged ? wanted(tr.doc) : value),
    },
    appendTransaction(transactions, _old, state) {
      if (transactions.some((tr) => tr.getMeta("skipTrailingNode"))) return null;
      if (!key.getState(state)) return null;
      return state.tr.insert(state.doc.content.size, type.create());
    },
  });
}

// A caret that lands in a closed toggle's hidden blocks (arrowing up into it, closing the toggle
// it is in) goes to the end of the toggle's line. A change from elsewhere (no undo step) leaves
// it, as the web leaves it on a Yjs change.
export function caretOutOfFolds(): Plugin {
  return new Plugin({
    key: new PluginKey("caretOutOfFolds"),
    appendTransaction(transactions, _old, state) {
      if (!transactions.some((tr) => tr.selectionSet || tr.docChanged)) return null;
      if (transactions.some((tr) => tr.getMeta("addToHistory") === false)) return null;
      const { selection } = state;
      if (!(selection instanceof TextSelection) || !selection.empty) return null;
      const hidden = hiddenIn(selection.$from);
      if (hidden === null) return null;
      const found = TextSelection.findFrom(state.doc.resolve(hidden + 1), 1, true);
      return state.tr.setSelection(
        TextSelection.create(state.doc, found ? found.$from.end() : hidden + 1),
      );
    },
  });
}

// Where the outermost closed toggle whose hidden blocks hold `$pos` starts.
export function hiddenIn($pos: ResolvedPos): number | null {
  for (let depth = 1; depth < $pos.depth; depth++) {
    const node = $pos.node(depth);
    if (isToggle(node) && isClosed(node) && $pos.index(depth) > 0) return $pos.before(depth);
  }
  return null;
}

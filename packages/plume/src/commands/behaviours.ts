// What stays true after every transaction (`appendTransaction`).
import type { Node as PMNode, ResolvedPos, Schema } from "prosemirror-model";
import { Plugin, PluginKey, TextSelection } from "prosemirror-state";

import { changeBetween, childStart } from "../fast-index";
import type { Names } from "../names";

// TipTap's TrailingNode as StarterKit sets it up: the document ends in an empty paragraph (the
// schema's default block) whenever its last block is anything else, so there is always a line
// below the last list, table or toggle to type in. Added after any transaction, as TipTap does.
export function trailingParagraph(names: Names, schema: Schema): Plugin | null {
  const type = schema.topNodeType.contentMatch.defaultType ?? names.type(schema, "paragraph");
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
      const tr = state.tr.insert(state.doc.content.size, type.create());
      // A page that came without one gets it at the first tap: nothing the person did, to undo.
      return transactions.some(({ docChanged }) => docChanged)
        ? tr
        : tr.setMeta("addToHistory", false);
    },
  });
}

// A caret that lands in a closed toggle's hidden blocks (arrowing up into it, closing the toggle
// it is in) goes to the end of the toggle's line. A change from elsewhere (no undo step) leaves
// it, as the web leaves it on a Yjs change.
export function caretOutOfFolds(names: Names): Plugin {
  return new Plugin({
    key: new PluginKey("caretOutOfFolds"),
    appendTransaction(transactions, _old, state) {
      if (!transactions.some((tr) => tr.selectionSet || tr.docChanged)) return null;
      if (transactions.some((tr) => tr.getMeta("addToHistory") === false)) return null;
      const { selection } = state;
      if (!(selection instanceof TextSelection) || !selection.empty) return null;
      const hidden = hiddenIn(names, selection.$from);
      if (hidden === null) return null;
      const found = TextSelection.findFrom(state.doc.resolve(hidden + 1), 1, true);
      return state.tr.setSelection(
        TextSelection.create(state.doc, found ? found.$from.end() : hidden + 1),
      );
    },
  });
}

// Where the outermost closed toggle whose hidden blocks hold `$pos` starts.
export function hiddenIn(names: Names, $pos: ResolvedPos): number | null {
  for (let depth = 1; depth < $pos.depth; depth++) {
    const node = $pos.node(depth);
    if (names.isToggle(node) && names.isClosed(node) && $pos.index(depth) > 0)
      return $pos.before(depth);
  }
  return null;
}

// A null where the schema's default is another value becomes the default. A shared page stores no null,
// so whoever reads it has the default, and the page this person sees has to be that one.
export function nullsAsDefaults(schema: Schema): Plugin | null {
  const defaults = new Map<string, [name: string, value: unknown][]>();
  for (const type of Object.values(schema.nodes)) {
    const own = Object.entries(type.spec.attrs ?? {}).flatMap(([name, spec]) =>
      spec.default === undefined || spec.default === null
        ? []
        : [[name, spec.default] as [string, unknown]],
    );
    if (own.length) defaults.set(type.name, own);
  }
  if (!defaults.size) return null;
  return new Plugin({
    appendTransaction(transactions, old, state) {
      if (!transactions.some(({ docChanged }) => docChanged)) return null;
      const { tr } = state;
      eachChanged(old.doc, state.doc, 0, (node, pos) => {
        for (const [name, value] of defaults.get(node.type.name) ?? [])
          if (node.attrs[name] === null) tr.setNodeAttribute(pos, name, value);
      });
      return tr.docChanged ? tr : null;
    },
  });
}

// The nodes in `now` that are not the same objects in `old`, but for those beside the first and last change.
function eachChanged(
  old: PMNode | null,
  now: PMNode,
  start: number,
  visit: (node: PMNode, pos: number) => void,
) {
  const [before, after] = [old?.content.content ?? [], now.content.content];
  const known = old && changeBetween(old.content, now.content);
  let first = known?.start ?? 0;
  if (first > 0) start += childStart(now.content, first);
  while (first < after.length && after[first] === before[first]) start += after[first++]!.nodeSize;
  let end = known ? after.length - known.newEnd : 0;
  while (end < after.length - first && after.at(-1 - end) === before.at(-1 - end)) end++;
  const alone = after.length - end - first === 1 && before.length === after.length;
  for (let index = first; index < after.length - end; index++) {
    const node = after[index]!;
    visit(node, start);
    eachChanged(alone ? before[index]! : null, node, start + 1, visit);
    start += node.nodeSize;
  }
}

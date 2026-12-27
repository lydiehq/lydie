// Markdown cannot store an empty paragraph, so the one a caret stops in goes again once the caret
// leaves it unused: the editor and the file stay alike.
import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import type { CalloutAttrs } from "./callout";
import { slashCommandsPluginKey } from "./slash-commands";
import { pageSuggestionPluginKey, wikiLinkSuggestionPluginKey } from "./wiki-link-suggestion";

const folded = (node: ProseMirrorNode) =>
  node.type.name === "callout" && (node.attrs as CalloutAttrs).fold === "closed";

// Blocks the caret cannot get below from inside. Lists, quotes and open callouts end in a line,
// and Enter on an empty last line leads out of them.
function closedAtEnd(node: ProseMirrorNode): boolean {
  if (!node.isBlock) return false;
  if (node.isTextblock) return node.type.spec.code === true;
  return (
    node.isAtom ||
    node.type.spec.tableRole === "table" ||
    node.type.name === "columnList" ||
    folded(node)
  );
}

const takesParagraphAtEnd = (node: ProseMirrorNode) =>
  !folded(node) &&
  node.canReplaceWith(node.childCount, node.childCount, node.type.schema.nodes.paragraph!);

// Where a forward move (ArrowDown when `vertical`, else ArrowRight) from the selection should
// stop instead of leaving a container: the end of that container's content, or null. The caret
// must already be at the edge it moves across (`atEdge`).
export function stopBelow(state: EditorState, vertical: boolean, atEdge: boolean): number | null {
  const { selection } = state;
  let $pos;
  let depth;
  let block: ProseMirrorNode;
  if (selection instanceof NodeSelection && selection.node.isBlock) {
    $pos = selection.$from;
    depth = $pos.depth + 1;
    block = selection.node;
  } else if (selection instanceof TextSelection && selection.empty && atEdge) {
    $pos = selection.$head;
    depth = $pos.depth;
    block = $pos.parent;
  } else {
    return null;
  }
  // The document itself always ends in a paragraph (TrailingNode).
  for (; depth > 1; depth--) {
    const parent = $pos.node(depth - 1);
    const index = $pos.index(depth - 1);
    if (index < parent.childCount - 1) {
      // Down from any cell of a table's last row leaves the table; a folded toggle's line is
      // all that shows of it.
      const stillAtEnd =
        (vertical && parent.type.spec.tableRole === "row") || (index === 0 && folded(parent));
      if (!stillAtEnd) return null;
    } else if (closedAtEnd(block) && takesParagraphAtEnd(parent)) {
      return $pos.end(depth - 1);
    }
    block = parent;
  }
  return null;
}

type Pending = { pos: number } | null;

const caretBelowKey = new PluginKey<Pending>("caretBelow");

// The empty paragraph the caret stops in. Neither adding it nor removing it is an undo step: an
// arrow key or a click changes nothing a person would undo.
function stopAt(state: EditorState, pos: number): Transaction {
  const tr = state.tr.insert(pos, state.schema.nodes.paragraph!.create());
  return tr
    .setSelection(TextSelection.create(tr.doc, pos + 1))
    .setMeta(caretBelowKey, { pos })
    .setMeta("addToHistory", false)
    .scrollIntoView();
}

const menuOpen = (state: EditorState) =>
  [slashCommandsPluginKey, wikiLinkSuggestionPluginKey, pageSuggestionPluginKey].some(
    (key) => (key.getState(state) as { active?: boolean } | undefined)?.active,
  );

function move(view: EditorView, vertical: boolean): boolean {
  const { state } = view;
  if (menuOpen(state)) return false;
  const { $head } = state.selection;
  const atEdge = vertical
    ? $head.parent.isTextblock && view.endOfTextblock("down")
    : $head.parentOffset === $head.parent.content.size;
  const pos = stopBelow(state, vertical, atEdge);
  if (pos === null) return false;
  view.dispatch(stopAt(state, pos));
  return true;
}

// A click below the last block of a container, inside the container's box.
function clickBelow(view: EditorView, pos: number, event: MouseEvent): boolean {
  if (!view.editable || event.button !== 0) return false;
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  const $pos = view.state.doc.resolve(pos);
  for (let depth = $pos.depth; depth >= 1; depth--) {
    const container = $pos.node(depth);
    const last = container.lastChild;
    if (!last || !closedAtEnd(last) || !takesParagraphAtEnd(container)) continue;
    const end = $pos.end(depth);
    const lastDom = view.nodeDOM(end - last.nodeSize);
    const containerDom = view.nodeDOM($pos.before(depth));
    if (!(lastDom instanceof HTMLElement) || !(containerDom instanceof HTMLElement)) continue;
    const box = containerDom.getBoundingClientRect();
    const inside =
      event.clientX >= box.left && event.clientX <= box.right && event.clientY <= box.bottom;
    if (!inside || event.clientY <= lastDom.getBoundingClientRect().bottom) continue;
    view.dispatch(stopAt(view.state, end));
    return true;
  }
  return false;
}

export const CaretBelow = Extension.create({
  name: "caretBelow",
  // Ahead of the table, code block, math and toggle bindings of the same keys, which leave the
  // container; below BlockSelect's, which moves selected blocks.
  priority: 115,

  addKeyboardShortcuts() {
    return {
      ArrowDown: () => move(this.editor.view, true),
      ArrowRight: () => move(this.editor.view, false),
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<Pending>({
        key: caretBelowKey,
        state: {
          init: () => null,
          apply(tr, pending, _old, state) {
            const meta = tr.getMeta(caretBelowKey) as Pending | undefined;
            if (meta !== undefined) return meta;
            if (!pending) return null;
            const pos = tr.mapping.map(pending.pos);
            const node = state.doc.nodeAt(pos);
            // Typed into (or gone): it is the person's now.
            if (node?.type.name !== "paragraph" || node.content.size > 0) return null;
            return { pos };
          },
        },
        props: { handleClick: clickBelow },
        appendTransaction(_trs, _old, state) {
          const pending = caretBelowKey.getState(state);
          if (!pending) return null;
          const { from, to } = state.selection;
          const inside = pending.pos + 1;
          if (from <= inside && to >= inside) return null;
          const tr = state.tr.setMeta(caretBelowKey, null).setMeta("addToHistory", false);
          // A container left with only this paragraph keeps it: it needs a block.
          if (state.doc.resolve(pending.pos).parent.childCount > 1) {
            tr.delete(pending.pos, pending.pos + 2);
          }
          return tr;
        },
      }),
    ];
  },
});

import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";
import type { Mappable } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorView } from "@tiptap/pm/view";

import { marquee } from "./marquee";

// Whole sibling blocks selected as blocks, as in Notion: what dragging an area over the page,
// Shift with the arrow keys on a selected block and a drag of several blocks by the handle make.
// The blocks are tinted (`.lydie-block-selected`, editor-content.css); the text in them is not
// selected.
export class BlockSelection extends Selection {
  // `from` and `to` are block boundaries in one parent; `backward` puts the head at `from`.
  static create(doc: ProseMirrorNode, from: number, to: number, backward = false) {
    const $from = doc.resolve(from);
    const $to = doc.resolve(to);
    return backward ? new BlockSelection($to, $from) : new BlockSelection($from, $to);
  }

  static valid(doc: ProseMirrorNode, from: number, to: number) {
    if (from >= to || from < 0 || to > doc.content.size) return false;
    const $from = doc.resolve(from);
    const $to = doc.resolve(to);
    return $from.depth === $to.depth && $from.sameParent($to) && !$from.parent.inlineContent;
  }

  get backward() {
    return this.head < this.anchor;
  }

  // The block the selection grows and shrinks from, and the one the arrow keys move.
  get anchorBlock() {
    return this.backward
      ? { from: this.to - this.$to.nodeBefore!.nodeSize, to: this.to }
      : { from: this.from, to: this.from + this.$from.nodeAfter!.nodeSize };
  }

  get headBlock() {
    return this.backward
      ? { from: this.from, to: this.from + this.$from.nodeAfter!.nodeSize }
      : { from: this.to - this.$to.nodeBefore!.nodeSize, to: this.to };
  }

  map(doc: ProseMirrorNode, mapping: Mappable): Selection {
    const from = mapping.map(this.from, 1);
    const to = mapping.map(this.to, -1);
    if (!BlockSelection.valid(doc, from, to)) {
      return Selection.near(doc.resolve(Math.min(from, doc.content.size)));
    }
    return BlockSelection.create(doc, from, to, this.backward);
  }

  eq(other: Selection): boolean {
    return (
      other instanceof BlockSelection && other.anchor === this.anchor && other.head === this.head
    );
  }

  toJSON() {
    return { type: "blocks", anchor: this.anchor, head: this.head };
  }

  static override fromJSON(doc: ProseMirrorNode, json: { anchor: number; head: number }) {
    const from = Math.min(json.anchor, json.head);
    const to = Math.max(json.anchor, json.head);
    if (!BlockSelection.valid(doc, from, to)) throw new RangeError("Invalid block selection");
    return BlockSelection.create(doc, from, to, json.head < json.anchor);
  }

  override getBookmark() {
    const { from, to, backward } = this;
    const bookmark = (a: number, b: number) => ({
      map: (mapping: Mappable) => bookmark(mapping.map(a, 1), mapping.map(b, -1)),
      resolve: (doc: ProseMirrorNode): Selection =>
        BlockSelection.valid(doc, a, b)
          ? BlockSelection.create(doc, a, b, backward)
          : Selection.near(doc.resolve(Math.min(a, doc.content.size))),
    });
    return bookmark(from, to);
  }
}

// No caret and no text highlight: the blocks' tint shows it.
BlockSelection.prototype.visible = false;

try {
  Selection.jsonID("blocks", BlockSelection);
} catch {
  // Registered already: the module was evaluated twice (hot reload).
}

type Range = { from: number; to: number };

// A selected block that reads as selected blocks do: not a selected image or embed, which has
// its ring.
const blockNode = (selection: Selection): selection is NodeSelection =>
  selection instanceof NodeSelection && selection.node.isBlock && !selection.node.isAtom;

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);

// Rows, cells and columns are not blocks of their own: a range among them stands for the block
// they are in. So does a nested list alone, which is its item's.
function liftable($pos: ResolvedPos, depth: number) {
  if (depth === 0) return false;
  const parent = $pos.node(depth);
  if (parent.type.spec.tableRole || parent.type.name === "columnList") return true;
  const self = depth < $pos.depth ? $pos.node(depth + 1) : null;
  return Boolean(self && LISTS.has(self.type.name) && !LISTS.has(parent.type.name));
}

// The sibling blocks that cover the document from `a` to `b`.
export function blocksBetween(doc: ProseMirrorNode, a: number, b: number): Range | null {
  const $from = doc.resolve(Math.min(a, b));
  const $to = doc.resolve(Math.max(a, b));
  const range = $from.blockRange($to);
  if (!range) return null;
  let { depth } = range;
  while (liftable($from, depth)) depth -= 1;
  if (depth === range.depth) return { from: range.start, to: range.end };
  return { from: $from.before(depth + 1), to: $to.after(depth + 1) };
}

// One level out: the block that holds the range.
function lifted(doc: ProseMirrorNode, range: Range): Range | null {
  const $from = doc.resolve(range.from);
  if ($from.depth === 0) return null;
  return blocksBetween(doc, $from.before(), $from.after());
}

// Shift with an arrow key: the head moves one block on, growing the selection or, on the
// anchor's other side, shrinking it. Past the first or last block of a list or another
// container, the container itself becomes the selected block and the head moves on from there.
export function extendBlocks(state: EditorState, direction: -1 | 1): Selection | null {
  const { selection, doc } = state;
  let anchor: Range;
  let head: Range;
  if (selection instanceof BlockSelection) {
    anchor = selection.anchorBlock;
    head = selection.headBlock;
  } else if (blockNode(selection)) {
    anchor = head = { from: selection.from, to: selection.to };
  } else {
    return null;
  }
  for (;;) {
    const $edge = doc.resolve(direction > 0 ? head.to : head.from);
    const next = direction > 0 ? $edge.nodeAfter : $edge.nodeBefore;
    if (next) {
      const shrinking = direction > 0 ? head.from < anchor.from : head.to > anchor.to;
      if (shrinking) {
        return direction > 0
          ? BlockSelection.create(doc, head.to, anchor.to, true)
          : BlockSelection.create(doc, anchor.from, head.from);
      }
      return direction > 0
        ? BlockSelection.create(doc, anchor.from, head.to + next.nodeSize)
        : BlockSelection.create(doc, head.from - next.nodeSize, anchor.to, true);
    }
    const outer = lifted(doc, head);
    if (!outer) return selection;
    anchor = head = outer;
  }
}

// An arrow key alone: the block next to the head, by itself.
function moveBlocks(state: EditorState, direction: -1 | 1): Selection | null {
  const { selection, doc } = state;
  if (!(selection instanceof BlockSelection)) return null;
  let head = selection.headBlock;
  for (;;) {
    const $edge = doc.resolve(direction > 0 ? head.to : head.from);
    const next = direction > 0 ? $edge.nodeAfter : $edge.nodeBefore;
    if (next) {
      return direction > 0
        ? BlockSelection.create(doc, head.to, head.to + next.nodeSize)
        : BlockSelection.create(doc, head.from - next.nodeSize, head.from);
    }
    const outer = lifted(doc, head);
    if (!outer) return BlockSelection.create(doc, head.from, head.to);
    head = outer;
  }
}

// A click with Shift while blocks are selected: the selection reaches to the clicked block.
function extendTo(state: EditorState, pos: number): Selection | null {
  const { selection, doc } = state;
  let anchor: Range;
  if (selection instanceof BlockSelection) anchor = selection.anchorBlock;
  else if (blockNode(selection)) anchor = { from: selection.from, to: selection.to };
  else return null;
  const before = pos < anchor.from;
  const range = blocksBetween(doc, before ? pos : anchor.from, before ? anchor.to : pos);
  return range && BlockSelection.create(doc, range.from, range.to, before);
}

function decorate(state: EditorState) {
  const { selection, doc } = state;
  const marks: Decoration[] = [];
  if (blockNode(selection)) {
    marks.push(Decoration.node(selection.from, selection.to, { class: "lydie-block-selected" }));
  } else if (selection instanceof BlockSelection) {
    const parent = selection.$from.parent;
    for (let i = selection.$from.index(), pos = selection.from; pos < selection.to; i++) {
      const size = parent.child(i).nodeSize;
      marks.push(Decoration.node(pos, pos + size, { class: "lydie-block-selected" }));
      pos += size;
    }
  }
  return marks.length ? DecorationSet.create(doc, marks) : DecorationSet.empty;
}

const blockSelectKey = new PluginKey<DecorationSet>("blockSelect");

const select = (view: EditorView, selection: Selection | null) => {
  if (!selection) return false;
  if (!selection.eq(view.state.selection)) {
    view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
  }
  return true;
};

export const BlockSelect = Extension.create({
  name: "blockSelect",
  // Above the list, table and Notion bindings of the same keys: they act on text.
  priority: 120,

  addKeyboardShortcuts() {
    const { editor } = this;
    const remove = () => {
      const { selection, tr } = editor.state;
      if (!(selection instanceof BlockSelection)) return false;
      if (!editor.isEditable) return true;
      // deleteRange takes along a list all of whose items go, and keeps the document valid.
      editor.view.dispatch(tr.deleteRange(selection.from, selection.to).scrollIntoView());
      return true;
    };
    const nest = (out: boolean) => {
      const { selection } = editor.state;
      if (!(selection instanceof BlockSelection)) return false;
      const item = selection.$from.nodeAfter!.type.name;
      if (item === "listItem" || item === "taskItem") {
        if (out) editor.commands.liftListItem(item);
        else editor.commands.sinkListItem(item);
      }
      return true;
    };
    return {
      "Shift-ArrowDown": () => select(editor.view, extendBlocks(editor.state, 1)),
      "Shift-ArrowUp": () => select(editor.view, extendBlocks(editor.state, -1)),
      ArrowDown: () => select(editor.view, moveBlocks(editor.state, 1)),
      ArrowUp: () => select(editor.view, moveBlocks(editor.state, -1)),
      // Into the first block's text, as in Notion. Never a new line in place of the blocks.
      Enter: () => {
        const { selection, doc } = editor.state;
        if (!(selection instanceof BlockSelection)) return false;
        const { from, to } = selection.anchorBlock;
        const caret = Selection.findFrom(doc.resolve(to - 1), -1, true);
        if (caret && caret.from > from) select(editor.view, caret);
        return true;
      },
      Backspace: remove,
      Delete: remove,
      // The indent handler would type a tab over the blocks. Selected list items nest and lift.
      Tab: () => nest(false),
      "Shift-Tab": () => nest(true),
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: blockSelectKey,
        state: {
          init: (_config, state) => decorate(state),
          apply: (tr, set, _old, state) =>
            tr.selectionSet || tr.docChanged ? decorate(state) : set,
        },
        props: {
          decorations: (state) => blockSelectKey.getState(state),
          // A stray key must not replace the selected blocks.
          handleTextInput: (view) => view.state.selection instanceof BlockSelection,
          handleDOMEvents: {
            mousedown: (view, event) => {
              if (event.button !== 0 || !event.shiftKey) return false;
              const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
              const next = hit && extendTo(view.state, hit.pos);
              if (!next) return false;
              // The browser would stretch a text selection to the click.
              event.preventDefault();
              view.dispatch(view.state.tr.setSelection(next));
              view.focus();
              return true;
            },
          },
        },
      }),
      marquee(),
    ];
  },
});

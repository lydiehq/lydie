import { blocksBetween } from "@lydie/plume";
import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";
import type { Mappable } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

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

// A selected block that reads as selected blocks do: not a selected image or embed, which has
// its ring.
export const blockNode = (selection: Selection): selection is NodeSelection =>
  selection instanceof NodeSelection && selection.node.isBlock && !selection.node.isAtom;

// A click with Shift while blocks are selected: the selection reaches to the clicked block.
function extendTo(state: EditorState, pos: number): Selection | null {
  const { selection, doc } = state;
  let anchor: { from: number; to: number };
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

export const BlockSelect = Extension.create({
  name: "blockSelect",
  // Its keys are the preset's (PlumeSelectedBlockKeys).
  priority: 120,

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

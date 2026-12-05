import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";

// The arrow keys between a page and an editor drawn inside one of its embeds (a synced block): at
// the edge of a block next to such an embed the caret moves into it, and at the edge of the
// embedded editor it moves back out, so the two read as one page. The editors find each other
// through the DOM, as TipTap keeps an editor on its root element (`dom.editor`).

type EditorDom = HTMLElement & { editor?: Editor };

// The editable editor drawn inside an embed's node view, if there is one.
export function embeddedEditorIn(dom: Node | null | undefined): Editor | null {
  if (!(dom instanceof HTMLElement)) return null;
  const inner = dom.querySelector<EditorDom>(".ProseMirror");
  const editor = inner?.editor;
  return editor && !editor.isDestroyed && editor.isEditable ? editor : null;
}

// The editor an embedded editor is drawn in, and the position of its embed there.
export function hostOf(editor: Editor): { host: Editor; pos: number } | null {
  const embed = editor.view.dom.parentElement?.closest<HTMLElement>('[data-type="embed"]');
  const host = embed?.parentElement?.closest<EditorDom>(".ProseMirror")?.editor;
  if (!embed || !host || host.isDestroyed) return null;
  let pos: number;
  try {
    pos = host.view.posAtDOM(embed, 0);
  } catch {
    return null;
  }
  for (const at of [pos, pos - 1]) {
    if (at >= 0 && host.state.doc.nodeAt(at)?.type.name === "embed") return { host, pos: at };
  }
  return null;
}

// The block next to the one holding the caret, above (-1) or below (1), at the nearest level that
// has one.
function neighbour(state: EditorState, dir: 1 | -1) {
  const { $head } = state.selection;
  for (let d = $head.depth; d > 0; d--) {
    const parent = $head.node(d - 1);
    const index = $head.index(d - 1);
    if (dir > 0 ? index < parent.childCount - 1 : index > 0) {
      const node = parent.child(index + dir);
      const pos = dir > 0 ? $head.after(d) : $head.before(d) - node.nodeSize;
      return { node, pos };
    }
  }
  return null;
}

export function focusEmbedded(editor: Editor, where: "start" | "end") {
  const { state } = editor;
  const selection = where === "start" ? Selection.atStart(state.doc) : Selection.atEnd(state.doc);
  editor.view.dispatch(state.tr.setSelection(selection).scrollIntoView());
  editor.view.focus();
}

// Out of an embedded editor into its host: before or after the embed, or the embed selected.
export function leaveEmbedded(editor: Editor, where: "before" | "after" | "select"): boolean {
  const at = hostOf(editor);
  if (!at) return false;
  const { host, pos } = at;
  const embed = host.state.doc.nodeAt(pos);
  if (!embed) return false;
  let tr = host.state.tr;
  let selection: Selection | null = null;
  if (where === "before") selection = Selection.findFrom(tr.doc.resolve(pos), -1, true);
  else if (where === "after") {
    const after = pos + embed.nodeSize;
    selection = Selection.findFrom(tr.doc.resolve(after), 1, true);
    // The page ends with it: a line to go on writing below, as at the end of any page.
    if (!selection && host.isEditable && after === tr.doc.content.size) {
      const paragraph = host.schema.nodes.paragraph?.create();
      if (paragraph) {
        tr = tr.insert(after, paragraph);
        selection = TextSelection.create(tr.doc, after + 1);
      }
    }
  }
  selection ??= NodeSelection.create(tr.doc, pos);
  host.view.dispatch(tr.setSelection(selection).scrollIntoView());
  host.view.focus();
  return true;
}

function enter(editor: Editor, dir: 1 | -1, vertical: boolean): boolean {
  const { selection } = editor.state;
  if (!selection.empty) return false;
  const edge = vertical ? (dir > 0 ? "down" : "up") : dir > 0 ? "right" : "left";
  if (!editor.view.endOfTextblock(edge)) return false;
  const next = neighbour(editor.state, dir);
  if (next?.node.type.name !== "embed") return false;
  const inner = embeddedEditorIn(editor.view.nodeDOM(next.pos));
  if (!inner) return false;
  focusEmbedded(inner, dir > 0 ? "start" : "end");
  return true;
}

function leave(editor: Editor, dir: 1 | -1, vertical: boolean): boolean {
  const { selection, doc } = editor.state;
  if (!selection.empty) return false;
  const edge = vertical ? (dir > 0 ? "down" : "up") : dir > 0 ? "right" : "left";
  if (!editor.view.endOfTextblock(edge)) return false;
  // Only at the first (or last) block of the embedded document.
  if (neighbour(editor.state, dir)) return false;
  if (!vertical) {
    const end = dir > 0 ? Selection.atEnd(doc) : Selection.atStart(doc);
    if (selection.head !== end.head) return false;
  }
  return leaveEmbedded(editor, dir > 0 ? "after" : "before");
}

function arrow(dir: 1 | -1, vertical: boolean) {
  return ({ editor }: { editor: Editor }) =>
    enter(editor, dir, vertical) || leave(editor, dir, vertical);
}

export const EmbedNavigation = Extension.create({
  name: "embedNavigation",
  // After everything else that uses these keys (lists, tables, menus, Escape selecting a block).
  priority: 5,

  addKeyboardShortcuts() {
    return {
      ArrowDown: arrow(1, true),
      ArrowUp: arrow(-1, true),
      ArrowRight: arrow(1, false),
      ArrowLeft: arrow(-1, false),
      // The block selected already: the embed it is in is selected in the page around it.
      Escape: ({ editor }) => leaveEmbedded(editor, "select"),
    };
  },
});

// An embed holding an editor, selected as a block: Enter goes into it. Before the editor's own
// Enter, which would add a line after the selected block.
export const EmbedEnter = Extension.create({
  name: "embedEnter",
  priority: 200,

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { selection } = editor.state;
        if (!(selection instanceof NodeSelection) || selection.node.type.name !== "embed") {
          return false;
        }
        const inner = embeddedEditorIn(editor.view.nodeDOM(selection.from));
        if (!inner) return false;
        focusEmbedded(inner, "start");
        return true;
      },
    };
  },
});

import type { Definitions } from "@lydie/plume";
import type { Node as PMNode } from "prosemirror-model";
import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import type { EditorState, Selection, Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { EditorView } from "prosemirror-view";

// Where the containers are that are closed in the document and open for the caret in them.
const caretFoldKey = new PluginKey<readonly number[]>("plumeCaretFold");
const NONE: readonly number[] = [];
const OPEN = { plumeCaretFold: true };

function isFolded(node: PMNode, definitions: Definitions): boolean {
  const definition = definitions.blocks[node.type.name];
  return definition?.tier === "container" && definition.folded?.(node) === true;
}

// The closed containers that hide the selection's head, outermost first.
function hiding({ $head }: Selection, definitions: Definitions): number[] {
  const found: number[] = [];
  for (let depth = 1; depth <= $head.depth; depth++) {
    const node = $head.node(depth);
    const definition = definitions.blocks[node.type.name];
    if (definition?.tier !== "container" || !definition.folded?.(node)) continue;
    if ($head.index(depth) >= (definition.shownWhenFolded?.(node) ?? 0))
      found.push($head.before(depth));
  }
  return found;
}

function wasThere(tr: Transaction, pos: number): boolean {
  if (!tr.docChanged) return true;
  const before = tr.mapping.invert().map(pos);
  return tr.before.nodeAt(before)?.type === tr.doc.nodeAt(pos)?.type;
}

function follow(tr: Transaction, open: readonly number[], definitions: Definitions) {
  const closed = tr.getMeta(caretFoldKey) as number | undefined;
  const { anchor, head } = tr.selection;
  const kept = open
    .map((pos) => tr.mapping.map(pos))
    .filter((pos) => {
      const node = pos === closed ? null : tr.doc.nodeAt(pos);
      if (!node || !isFolded(node, definitions)) return false;
      return [anchor, head].some((at) => pos < at && at < pos + node.nodeSize);
    });
  // Not when a page is loaded, nor for what someone else made: only what the person did.
  if (tr.selection instanceof TextSelection && tr.getMeta("addToHistory") !== false) {
    const hidden = hiding(tr.selection, definitions).filter((pos) => !kept.includes(pos));
    if (hidden.length && !wasThere(tr, hidden[0]!)) kept.push(...hidden);
  }
  return kept.length ? kept : NONE;
}

// A container made closed around the caret is open in the view while the caret is in it, as a
// Session has it.
export function caretFold(definitions: Definitions): Plugin {
  return new Plugin<readonly number[]>({
    key: caretFoldKey,
    state: { init: () => NONE, apply: (tr, open) => follow(tr, open, definitions) },
    props: {
      decorations(state) {
        const open = openForCaret(state);
        if (!open.length) return null;
        const drawn = open.map((pos) =>
          Decoration.node(
            pos,
            pos + state.doc.nodeAt(pos)!.nodeSize,
            { class: "plume-caret-open" },
            OPEN,
          ),
        );
        return DecorationSet.create(state.doc, drawn);
      },
    },
  });
}

export function openForCaret(state: EditorState): readonly number[] {
  return caretFoldKey.getState(state) ?? NONE;
}

// For a node view: whether its closed container is to be drawn open.
export function isOpenForCaret(decorations: readonly Decoration[]): boolean {
  return decorations.some(
    (decoration) => (decoration.spec as Partial<typeof OPEN>).plumeCaretFold === true,
  );
}

// Closes a container that is open only for the caret in it. False for any other.
export function closeForCaret(view: EditorView, pos: number): boolean {
  if (!openForCaret(view.state).includes(pos)) return false;
  view.dispatch(view.state.tr.setMeta(caretFoldKey, pos));
  return true;
}

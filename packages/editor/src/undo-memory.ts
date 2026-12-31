// What a page's editor could undo, kept after it closed. A tab that is not shown for a while loses its editor.
import { closeHistory, history, undo, undoDepth } from "@tiptap/pm/history";
import type { Node } from "@tiptap/pm/model";
import { EditorState, Selection } from "@tiptap/pm/state";
import { Step } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";

// How to take one change back, and what was selected before it.
type Change = { back: object[]; selection: object };
type Memory = { page: string; changes: Change[] };

const MAX_PAGES = 50;
// Characters, of all the changes of a page. A change that took much away holds it all.
const MAX_SIZE = 256 * 1024;

const memories = new Map<string, Memory>();

// prosemirror-history's own name for its state.
const KEY = "history$";
type WithHistory = EditorState & { [KEY]?: unknown };

const said = (doc: Node) => JSON.stringify(doc.toJSON());

// A state of nothing but a page and what can be undone in it: the editor's plugins do their work on each change.
function bare(doc: Node, own?: unknown): WithHistory {
  const state = EditorState.create({ doc, plugins: [history()] }) as WithHistory;
  if (own) state[KEY] = own;
  return state;
}

export function rememberUndo(name: string, state: EditorState) {
  memories.delete(name);
  const own = (state as WithHistory)[KEY];
  if (!own) return;
  let now = bare(state.doc, own);
  const changes: Change[] = [];
  let size = 0;
  const isUndone = () =>
    undo(now, (tr) => {
      now = now.apply(tr) as WithHistory;
      const change = {
        back: tr.steps.map((step) => step.toJSON() as object),
        selection: now.selection.toJSON() as object,
      };
      size += JSON.stringify(change).length;
      if (size <= MAX_SIZE) changes.push(change);
    });
  while (size <= MAX_SIZE && isUndone());
  if (!changes.length) return;
  memories.set(name, { page: said(state.doc), changes });
  if (memories.size > MAX_PAGES) memories.delete(memories.keys().next().value!);
}

// Nothing where the page is not as it was left.
export function recallUndo(name: string, view: EditorView) {
  const memory = memories.get(name);
  const { doc, schema } = view.state;
  if (!memory || !(KEY in view.state) || undoDepth(view.state) || memory.page !== said(doc)) return;
  memories.delete(name);
  let start = doc;
  const forth: Step[][] = [];
  for (const { back } of memory.changes) {
    const steps: Step[] = [];
    for (const json of back) {
      const step = Step.fromJSON(schema, json);
      steps.unshift(step.invert(start));
      start = step.apply(start).doc!;
    }
    forth.unshift(steps);
  }
  let now = bare(start);
  for (const [index, steps] of forth.entries()) {
    const { selection } = memory.changes[forth.length - 1 - index]!;
    now = now.apply(
      now.tr.setSelection(Selection.fromJSON(now.doc, selection as never)),
    ) as WithHistory;
    const tr = closeHistory(now.tr);
    for (const step of steps) tr.step(step);
    now = now.apply(tr) as WithHistory;
  }
  const state = view.state.apply(view.state.tr) as WithHistory;
  state[KEY] = now[KEY];
  view.updateState(state);
}

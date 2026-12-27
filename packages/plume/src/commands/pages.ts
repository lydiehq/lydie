// Notion's "turn into page" (Mod-Alt-9) and "insert a sub-page": the engine cannot make a page, so
// it asks the host (`{ type: "host", name, id, payload: { title } }`) and keeps
// where the link goes, following later changes. The host answers with the command `respond`
// (`{ id, value }`, `value` the link as ProseMirror JSON, or null when no page was made).
import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";

import type { Names } from "../names";
import { request } from "../requests";

type Pending =
  // The line at `start` becomes the link; its text was `from` to `to`.
  | { id: string; kind: "line"; start: number; from: number; to: number }
  // The link goes in at `at`.
  | { id: string; kind: "caret"; at: number };

type Change = { add: Pending } | { remove: string };

// `asked` numbers the requests within one editor, so ids do not depend on what else ran.
type Pages = { pending: readonly Pending[]; asked: number };

const pagesKey = new PluginKey<Pages>("plumePages");

// Where the pending pages' links go, mapped through every change. One whose place was deleted
// is forgotten, and its answer does nothing.
export function pendingPages(): Plugin {
  return new Plugin<Pages>({
    key: pagesKey,
    state: {
      init: () => ({ pending: [], asked: 0 }),
      apply(tr, pages) {
        const { pending, asked } = pages;
        let next = pending;
        if (tr.docChanged && pending.length) {
          const mapped: Pending[] = [];
          for (const page of pending) {
            const moved = mapPending(page, tr);
            if (moved) mapped.push(moved);
          }
          next = mapped;
        }
        const change = tr.getMeta(pagesKey) as Change | undefined;
        if (!change) return next === pending ? pages : { pending: next, asked };
        if ("add" in change) return { pending: [...next, change.add], asked: asked + 1 };
        return { pending: next.filter((page) => page.id !== change.remove), asked };
      },
    },
  });
}

function mapPending(page: Pending, tr: Transaction): Pending | null {
  const map = (pos: number, assoc: 1 | -1) => {
    const result = tr.mapping.mapResult(pos, assoc);
    return result.deleted ? null : result.pos;
  };
  if (page.kind === "caret") {
    const at = map(page.at, 1);
    return at === null ? null : { ...page, at };
  }
  const start = map(page.start, 1);
  if (start === null) return null;
  // Text typed at either end of the line meanwhile stays beside the link.
  const from = tr.mapping.map(page.from, 1);
  const to = tr.mapping.map(page.to, -1);
  return { ...page, start, from, to };
}

const pending = (state: EditorState) => pagesKey.getState(state)?.pending ?? [];
const nextId = (state: EditorState) => `page${(pagesKey.getState(state)?.asked ?? 0) + 1}`;

const onLine = (names: Names, { selection }: EditorState) =>
  names.is(selection.$from.parent, "paragraph") || names.is(selection.$from.parent, "heading");

function ask(state: EditorState, name: string, page: Pending, title: string): Transaction {
  const change: Change = { add: page };
  return request(state.tr.setMeta(pagesKey, change), {
    type: "host",
    name,
    id: page.id,
    payload: { title },
  });
}

// Mod-Alt-9: the caret's paragraph or heading becomes a link to a new page titled with its text.
// Pressed again before the page is in, nothing more is asked.
export const lineIntoPage =
  (names: Names, request: string): Command =>
  (state, dispatch) => {
    if (!onLine(names, state)) return false;
    const { $from } = state.selection;
    const start = $from.before();
    if (pending(state).some((page) => page.kind === "line" && page.start === start)) return true;
    const block = $from.parent;
    const id = nextId(state);
    const page: Pending = {
      id,
      kind: "line",
      start,
      from: start + 1,
      to: start + 1 + block.content.size,
    };
    dispatch?.(ask(state, request, page, block.textContent.trim()));
    return true;
  };

// The `/` menu's "Page": a link to a new page titled `title` at the caret.
export const insertPage =
  (names: Names, request: string, title: string): Command =>
  (state, dispatch) => {
    if (!onLine(names, state)) return false;
    const id = nextId(state);
    dispatch?.(ask(state, request, { id, kind: "caret", at: state.selection.from }, title));
    return true;
  };

// The host's answer to a request: the link where it was asked for.
export const respond =
  (names: Names, id: unknown, value: unknown): Command =>
  (state, dispatch) => {
    const page = pending(state).find((entry) => entry.id === id);
    if (!page) return false;
    const done: Change = { remove: page.id };
    const tr = state.tr.setMeta(pagesKey, done);
    const link = value ? state.schema.nodeFromJSON(value) : null;
    if (link && page.kind === "caret") {
      const { selection } = state;
      const caretThere = selection.empty && selection.from === page.at;
      tr.insert(page.at, [link, state.schema.text(" ")]);
      if (caretThere) tr.setSelection(TextSelection.create(tr.doc, page.at + link.nodeSize + 1));
    } else if (link && page.kind === "line") {
      const line = state.doc.nodeAt(page.start);
      if (line?.isTextblock) {
        const start = page.start + 1;
        const end = start + line.content.size;
        const inside = (pos: number) => (pos >= start && pos <= end ? pos : null);
        const to = inside(page.to) ?? start;
        const from = Math.min(inside(page.from) ?? to, to);
        tr.replaceWith(from, to, link);
        const paragraph = names.type(state.schema, "paragraph");
        if (paragraph && line.type !== paragraph) tr.setNodeMarkup(page.start, paragraph);
      }
    }
    dispatch?.(tr);
    return true;
  };

import type { ThreadAnchor, ThreadKind } from "@lydie/plugin-api";
// Threads in the text: the passage each open thread is anchored to, painted as a decoration.
// View state only. Threads arrive in meta-only transactions (nothing is saved or synced by
// this), and a passage follows edits through the transaction's mapping; a thread whose passage
// is not known (new, or its text was replaced wholesale) is looked up again by its quote.
import { Decoration, DecorationSet, Extension, Plugin, PluginKey } from "@lydie/plugin-api/editor";
import type { EditorState, ProseMirrorNode, Transaction } from "@lydie/plugin-api/editor";

import { docText, rangeOf } from "./text.ts";
import type { DocText, Range } from "./text.ts";

export type Marked = { id: string; kind: ThreadKind; anchor: ThreadAnchor };

// The open card, or the comment being written: one at a time. A draft is about a passage
// (`anchor`, with `range` following it through edits, null once it is gone) or the page (`anchor`
// null). `seq` tells one draft from the next.
export type Focus =
  | { kind: "none" }
  | { kind: "open"; id: string }
  | { kind: "drafting"; seq: number; anchor: ThreadAnchor | null; range: Range | null };

export type ThreadsState = {
  threads: readonly Marked[];
  ranges: ReadonlyMap<string, Range>;
  focus: Focus;
  // Threads whose passage was looked for and not found. Not looked for again on every edit (it
  // reads the whole document's text), only once typing pauses (RETRY_DELAY).
  missing: ReadonlySet<string>;
  decorations: DecorationSet;
};

export type ThreadsMeta = {
  threads?: readonly Marked[];
  // Open a thread's card (a draft gives way to it), or close the open one.
  open?: string | null;
  draft?: Extract<Focus, { kind: "drafting" }>;
  // Ends that draft, and no newer one.
  closeDraft?: number;
  // Look for the missing passages again.
  retry?: true;
};

export const RETRY_DELAY = 1000;

export const threadsKey = new PluginKey<ThreadsState>("lydie-threads");

// A note (what agents leave) and a comment look the same: to a reader both are a comment.
const PASSAGE = "cursor-pointer rounded-[2px] border-b border-yellow-400 bg-yellow-100";
const ACTIVE = "cursor-pointer rounded-[2px] border-b border-yellow-500 bg-yellow-200";

function decorate(doc: ProseMirrorNode, state: Omit<ThreadsState, "decorations" | "missing">) {
  const decorations: Decoration[] = [];
  for (const thread of state.threads) {
    const range = state.ranges.get(thread.id);
    if (!range) continue;
    decorations.push(
      Decoration.inline(range.from, range.to, {
        class: state.focus.kind === "open" && thread.id === state.focus.id ? ACTIVE : PASSAGE,
        "data-thread": thread.id,
        "data-thread-kind": thread.kind,
      }),
    );
  }
  if (state.focus.kind === "drafting" && state.focus.range) {
    const { from, to } = state.focus.range;
    decorations.push(
      Decoration.inline(from, to, {
        class: ACTIVE,
        "data-thread-draft": "",
      }),
    );
  }
  return decorations.length ? DecorationSet.create(doc, decorations) : DecorationSet.empty;
}

const EMPTY: ThreadsState = {
  threads: [],
  ranges: new Map(),
  focus: { kind: "none" },
  missing: new Set(),
  decorations: DecorationSet.empty,
};

const sameAnchor = (a: ThreadAnchor, b: ThreadAnchor) =>
  a.quote === b.quote && a.prefix === b.prefix && a.suffix === b.suffix;

export function threadsState(state: EditorState): ThreadsState {
  return threadsKey.getState(state) ?? EMPTY;
}

export const NO_FOCUS: Focus = EMPTY.focus;

export const activeOf = (focus: Focus) => (focus.kind === "open" ? focus.id : null);

function nextFocus(
  previous: Focus,
  meta: ThreadsMeta | undefined,
  tr: Transaction,
  threads: readonly Marked[],
): Focus {
  let focus = previous;
  if (meta?.draft) focus = meta.draft;
  else if (meta?.closeDraft !== undefined) {
    if (focus.kind === "drafting" && focus.seq === meta.closeDraft) focus = NO_FOCUS;
  } else if (meta && "open" in meta) {
    if (meta.open) focus = { kind: "open", id: meta.open };
    else if (focus.kind === "open") focus = NO_FOCUS;
  }
  if (focus.kind === "drafting" && focus.range && tr.docChanged && focus === previous) {
    const from = tr.mapping.map(focus.range.from, 1);
    const to = tr.mapping.map(focus.range.to, -1);
    focus = { ...focus, range: from < to ? { from, to } : null };
  }
  if (focus.kind === "open") {
    const id = focus.id;
    if (!threads.some((t) => t.id === id)) return NO_FOCUS;
  }
  return focus;
}

// The innermost thread at a document position, if any.
export function threadAt(state: ThreadsState, pos: number): string | null {
  let hit: { id: string; size: number } | null = null;
  for (const [id, range] of state.ranges) {
    if (pos < range.from || pos > range.to) continue;
    const size = range.to - range.from;
    if (!hit || size < hit.size) hit = { id, size };
  }
  return hit?.id ?? null;
}

export function applyThreads(
  tr: Transaction,
  previous: ThreadsState,
  doc: ProseMirrorNode,
): ThreadsState {
  const meta = tr.getMeta(threadsKey) as ThreadsMeta | undefined;
  if (!meta && !tr.docChanged) return previous;
  const threads = meta?.threads ?? previous.threads;
  const before = new Map(previous.threads.map((t) => [t.id, t]));
  const ranges = new Map<string, Range>();
  const missing = new Set<string>();
  let text: DocText | null = null;
  for (const thread of threads) {
    const known = before.get(thread.id);
    const same = known !== undefined && sameAnchor(known.anchor, thread.anchor);
    let range = same ? previous.ranges.get(thread.id) : undefined;
    if (range && tr.docChanged) {
      const from = tr.mapping.map(range.from, 1);
      const to = tr.mapping.map(range.to, -1);
      range = from < to ? { from, to } : undefined;
    }
    // A passage looked for and not found is looked for again on a retry, not per edit.
    if (!range && (!same || !previous.missing.has(thread.id) || meta?.retry)) {
      text ??= docText(doc);
      range = rangeOf(text, thread.anchor) ?? undefined;
    }
    if (range) ranges.set(thread.id, range);
    else missing.add(thread.id);
  }
  const state = { threads, ranges, focus: nextFocus(previous.focus, meta, tr, threads) };
  return { ...state, missing, decorations: decorate(doc, state) };
}

export const ThreadsExtension = Extension.create({
  name: "lydieThreads",
  addProseMirrorPlugins() {
    return [
      new Plugin<ThreadsState>({
        key: threadsKey,
        state: {
          init: () => EMPTY,
          apply: (tr, previous, _old, next) => applyThreads(tr, previous, next.doc),
        },
        view() {
          let timer: ReturnType<typeof setTimeout> | undefined;
          return {
            update(view, prevState) {
              if (view.state.doc === prevState.doc) return;
              clearTimeout(timer);
              if (threadsState(view.state).missing.size === 0) return;
              timer = setTimeout(() => {
                if (view.isDestroyed) return;
                const meta: ThreadsMeta = { retry: true };
                view.dispatch(
                  view.state.tr.setMeta(threadsKey, meta).setMeta("addToHistory", false),
                );
              }, RETRY_DELAY);
            },
            destroy: () => clearTimeout(timer),
          };
        },
        props: {
          decorations: (state) => threadsKey.getState(state)?.decorations,
          // A click on a passage opens its thread; a click elsewhere closes the open one (a
          // draft stays). The click still places the cursor.
          handleClick(view, pos) {
            const state = threadsState(view.state);
            const id = threadAt(state, pos);
            if (id !== activeOf(state.focus)) {
              const meta: ThreadsMeta = { open: id };
              view.dispatch(view.state.tr.setMeta(threadsKey, meta).setMeta("addToHistory", false));
            }
            return false;
          },
        },
      }),
    ];
  },
});

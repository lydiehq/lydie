// Revealing a page an agent just wrote: its words fade in one after another, in reading order, as
// if it were being written in front of you. View only (decorations): the document, the file and
// what is saved are untouched, and the text is all there for search and screen readers at once.
import { Decoration, DecorationSet, Extension, Plugin, PluginKey } from "@lydie/plugin-api/editor";
import type { ProseMirrorNode } from "@lydie/plugin-api/editor";

import { revealArmed } from "./follow.ts";

// The whole page is shown in about this long, however long it is.
export const REVEAL_MS = 2600;
const MIN_STEP_MS = 5;
const MAX_STEP_MS = 32;
const FADE_MS = 320;

// Each piece starts transparent (`starting:`, so it is the element's first style) and fades in
// after its turn's delay.
const PIECE =
  "opacity-100 transition-opacity duration-300 ease-out starting:opacity-0 motion-reduce:transition-none";

// Words with the space after them, as [from, to) offsets into `text`.
export function wordRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const match of text.matchAll(/\S+\s*/g)) {
    ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges;
}

// The delay between pieces, and how long until the last one has faded in.
export function pace(pieces: number): { stepMs: number; totalMs: number } {
  const stepMs = Math.min(MAX_STEP_MS, Math.max(MIN_STEP_MS, REVEAL_MS / Math.max(1, pieces)));
  return { stepMs, totalMs: Math.round(pieces * stepMs) + FADE_MS };
}

// `turn`: its place in the order the pieces are shown in.
type Piece = { from: number; to: number; node: boolean; turn: number };

// A list item's marker (its bullet, number or checkbox) shows with the item's first word.
const ITEM = /^(listItem|taskItem)$/;

function pieces(doc: ProseMirrorNode): { all: Piece[]; turns: number } {
  const all: Piece[] = [];
  let turn = 0;
  doc.descendants((node, pos) => {
    if (node.isText) {
      for (const [from, to] of wordRanges(node.text ?? "")) {
        all.push({ from: pos + from, to: pos + to, node: false, turn: turn++ });
      }
      return false;
    }
    // Images, embeds, rules: one piece each.
    if (node.isAtom) {
      all.push({ from: pos, to: pos + node.nodeSize, node: true, turn: turn++ });
      return false;
    }
    if (ITEM.test(node.type.name)) {
      all.push({ from: pos, to: pos + node.nodeSize, node: true, turn });
    }
    return true;
  });
  return { all, turns: turn };
}

export const revealKey = new PluginKey<DecorationSet>("lydie-chat-reveal");

// A reveal under way in a view: when it started, and where each piece ends, in order, so a caret
// can travel with it.
export type RevealRun = { startedAt: number; stepMs: number; totalMs: number; ends: number[] };

export const revealRuns = new WeakMap<object, RevealRun>();

// The decorations that reveal `doc`, and the run they are: its pace and where its pieces end.
export function revealDecorations(doc: ProseMirrorNode): { set: DecorationSet; run: RevealRun } {
  const { all, turns } = pieces(doc);
  const { stepMs, totalMs } = pace(turns);
  const decorations = all.map((piece) => {
    const attrs = { class: PIECE, style: `transition-delay:${Math.round(piece.turn * stepMs)}ms` };
    return piece.node
      ? Decoration.node(piece.from, piece.to, attrs)
      : Decoration.inline(piece.from, piece.to, attrs);
  });
  // The caret is at the end of the word being shown; list items are not places of their own.
  const ends = all.filter((piece) => !piece.node || piece.to - piece.from === 1).map((p) => p.to);
  return {
    set: DecorationSet.create(doc, decorations),
    run: {
      startedAt: Date.now(),
      stepMs,
      totalMs,
      ends: ends.length ? ends : all.map((p) => p.to),
    },
  };
}

// The document position the reveal has reached at `now`, or null once it is over.
export function revealPosition(run: RevealRun, now: number): number | null {
  const elapsed = now - run.startedAt;
  if (elapsed >= run.totalMs || run.ends.length === 0) return null;
  const index = Math.min(run.ends.length - 1, Math.max(0, Math.floor(elapsed / run.stepMs)));
  return run.ends[index]!;
}

// Views whose reveal has been started (by the plugin itself, or by `RevealOverlay`).
export const revealedViews = new WeakSet<object>();

export const revealExtension = Extension.create({
  name: "chatReveal",
  addProseMirrorPlugins() {
    // Set when the editor's first state already reveals: the view then ends it.
    let first: RevealRun | null = null;
    return [
      new Plugin<DecorationSet>({
        key: revealKey,
        state: {
          // An editor made the moment a written page opens has the reveal in its first state,
          // so its text is never painted whole first.
          init(_, state) {
            if (!revealArmed() || !state.doc.textContent.trim()) return DecorationSet.empty;
            const { set, run } = revealDecorations(state.doc);
            first = run;
            return set;
          },
          apply(tr, set) {
            const meta = tr.getMeta(revealKey) as DecorationSet | "stop" | undefined;
            if (meta === "stop") return DecorationSet.empty;
            if (meta) return meta;
            return set.map(tr.mapping, tr.doc);
          },
        },
        props: {
          decorations: (state) => revealKey.getState(state),
        },
        view(view) {
          if (first === null) return {};
          revealedViews.add(view);
          revealRuns.set(view, first);
          const timer = setTimeout(() => {
            if (!view.isDestroyed) {
              view.dispatch(
                view.state.tr.setMeta(revealKey, "stop").setMeta("addToHistory", false),
              );
            }
          }, first.totalMs);
          return { destroy: () => clearTimeout(timer) };
        },
      }),
    ];
  },
});

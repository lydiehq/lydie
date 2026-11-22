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

type Piece = { from: number; to: number; node: boolean };

function pieces(doc: ProseMirrorNode): Piece[] {
  const found: Piece[] = [];
  doc.descendants((node, pos) => {
    if (node.isText) {
      for (const [from, to] of wordRanges(node.text ?? "")) {
        found.push({ from: pos + from, to: pos + to, node: false });
      }
      return false;
    }
    // Images, embeds, rules: one piece each.
    if (node.isAtom) {
      found.push({ from: pos, to: pos + node.nodeSize, node: true });
      return false;
    }
    return true;
  });
  return found;
}

export const revealKey = new PluginKey<DecorationSet>("lydie-chat-reveal");

// The decorations that reveal `doc`, and how long the reveal takes.
export function revealDecorations(doc: ProseMirrorNode): { set: DecorationSet; totalMs: number } {
  const all = pieces(doc);
  const { stepMs, totalMs } = pace(all.length);
  const decorations = all.map((piece, index) => {
    const attrs = { class: PIECE, style: `transition-delay:${Math.round(index * stepMs)}ms` };
    return piece.node
      ? Decoration.node(piece.from, piece.to, attrs)
      : Decoration.inline(piece.from, piece.to, attrs);
  });
  return { set: DecorationSet.create(doc, decorations), totalMs };
}

// Views whose reveal has been started (by the plugin itself, or by `RevealOverlay`).
export const revealedViews = new WeakSet<object>();

export const revealExtension = Extension.create({
  name: "chatReveal",
  addProseMirrorPlugins() {
    // Set when the editor's first state already reveals: the view then ends it.
    let endAfter: number | null = null;
    return [
      new Plugin<DecorationSet>({
        key: revealKey,
        state: {
          // An editor made the moment a written page opens has the reveal in its first state,
          // so its text is never painted whole first.
          init(_, state) {
            if (!revealArmed() || !state.doc.textContent.trim()) return DecorationSet.empty;
            const { set, totalMs } = revealDecorations(state.doc);
            endAfter = totalMs;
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
          if (endAfter === null) return {};
          revealedViews.add(view);
          const timer = setTimeout(() => {
            if (!view.isDestroyed) {
              view.dispatch(
                view.state.tr.setMeta(revealKey, "stop").setMeta("addToHistory", false),
              );
            }
          }, endAfter);
          return { destroy: () => clearTimeout(timer) };
        },
      }),
    ];
  },
});

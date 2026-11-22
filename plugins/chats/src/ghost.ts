// The passage an agent's edit replaced, kept on screen for a moment after it is gone: a copy of
// how it looked, laid over where it was, that dims and gives way to the new text. Outside the
// editor's own element, so the document never knows of it.
import type { EditorView } from "@lydie/plugin-api/editor";

import type { Range } from "./reveal.ts";

// How long the old passage is seen dimmed before the new one starts to be written in.
export const GHOST_MS = 750;
const DIM_MS = 220;
const LEAVE_MS = 260;

// Copies the top-level blocks of `range` as they look now. Call before the edit reaches the
// view; the returned function shows the copy (after it has) and removes it when its time is up.
export function ghostOf(view: EditorView, range: Range): (() => void) | null {
  const host = view.dom.parentElement;
  if (!host || range.to <= range.from) return null;
  const blocks: HTMLElement[] = [];
  view.state.doc.nodesBetween(range.from, range.to, (_node, pos) => {
    const dom = view.nodeDOM(pos);
    if (dom instanceof HTMLElement) blocks.push(dom);
    return false;
  });
  const first = blocks[0];
  if (!first) return null;
  // Where the passage's first block is: the copy has no padding of its own.
  const place = first.getBoundingClientRect();

  const ghost = document.createElement("div");
  ghost.setAttribute("aria-hidden", "true");
  ghost.dataset.testid = "agent-edit-ghost";
  // The editor's own classes, so the copy is set as the text was.
  ghost.className = view.dom.className.replace(/\bProseMirror-focused\b/, "");
  Object.assign(ghost.style, {
    position: "absolute",
    top: "0",
    left: "0",
    width: `${place.width}px`,
    margin: "0",
    padding: "0",
    minHeight: "0",
    pointerEvents: "none",
    userSelect: "none",
    zIndex: "5",
    transition: `opacity ${DIM_MS}ms ease-out`,
  });
  for (const [index, block] of blocks.entries()) {
    const copy = block.cloneNode(true) as HTMLElement;
    if (index === 0) copy.style.marginTop = "0";
    ghost.append(copy);
  }

  return () => {
    host.append(ghost);
    // Wherever the host puts an absolute child, the copy goes where the passage was.
    const placed = ghost.getBoundingClientRect();
    ghost.style.transform = `translate(${place.left - placed.left}px, ${place.top - placed.top}px)`;
    requestAnimationFrame(() => {
      ghost.style.opacity = "0.35";
    });
    setTimeout(() => {
      ghost.style.transitionDuration = `${LEAVE_MS}ms`;
      ghost.style.opacity = "0";
    }, GHOST_MS - LEAVE_MS);
    setTimeout(() => ghost.remove(), GHOST_MS + 40);
  };
}

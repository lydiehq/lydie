import type { Editor, NodeViewRenderer } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import type { EditorView, NodeView, ViewMutationRecord } from "@tiptap/pm/view";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import type { NodeViewProps } from "@tiptap/react";
import { useEffect, useRef } from "react";

import { embedSource } from "../../extensions/embed";
import type { EmbedAttrs } from "../../extensions/embed";
import { useLydieEditorSlots } from "../context";
import { startBlockDrag } from "../drag-preview";

// Something the browser drags by itself inside an embed (an attachment's image, a link in a
// transcluded page) moves the embed, as its block handle does. TipTap's node view keeps drag
// events from ProseMirror, so the browser's own drag carried a copy of that content (an image
// with a `blob:` URL) and the drop inserted it beside the embed, which stayed.
function dragEmbed(editor: Editor, pos: number, event: DragEvent) {
  const { view } = editor;
  const transfer = event.dataTransfer;
  if (event.defaultPrevented || !view.editable || !transfer) return;
  const selection = NodeSelection.create(view.state.doc, pos);
  const slice = selection.content();
  const { dom, text } = view.serializeForClipboard(slice);
  transfer.clearData();
  transfer.setData("text/html", dom.innerHTML);
  transfer.setData("text/plain", text);
  transfer.effectAllowed = "copyMove";
  // `node` is what ProseMirror's drop deletes (not in its types; TipTap's drag handle sets it too).
  const dragging = { slice, move: true, node: selection } as EditorView["dragging"];
  view.dragging = dragging;
  view.dispatch(view.state.tr.setSelection(selection));
  startBlockDrag(editor, event);
  // ProseMirror does not see this drag's dragend (the node view stops it either way), and a drag
  // that ends outside the editor never reaches the drop that clears `dragging`.
  document.addEventListener(
    "dragend",
    () =>
      setTimeout(() => {
        if (view.dragging === dragging) view.dragging = null;
      }, 50),
    { once: true },
  );
}

// An editor the host draws inside the embed (a synced block) handles its own events, selection
// and DOM: the page's editor would otherwise take its keys, paste and clicks, and read its caret
// as a selection of the embed.
function inEmbeddedEditor(target: EventTarget | Node | null, dom: HTMLElement): boolean {
  const el =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  const editor = el?.closest("[data-lydie-editor]");
  return Boolean(editor && dom.contains(editor));
}

export const embedViewRenderer: NodeViewRenderer = (props) => {
  const view = ReactNodeViewRenderer(EmbedView)(props) as NodeView & {
    dom: HTMLElement;
    stopEvent: (event: Event) => boolean;
    ignoreMutation: (mutation: ViewMutationRecord) => boolean;
  };
  const stopEvent = view.stopEvent.bind(view);
  const ignoreMutation = view.ignoreMutation.bind(view);
  view.stopEvent = (event) => inEmbeddedEditor(event.target, view.dom) || stopEvent(event);
  view.ignoreMutation = (mutation) =>
    inEmbeddedEditor(mutation.target, view.dom) || ignoreMutation(mutation);
  return view;
};

// `![[target]]`: what to show is the host's business (`renderEmbed`); without it, the source.
export function EmbedView({ node, selected, editor, getPos }: NodeViewProps) {
  const { renderEmbed } = useLydieEditorSlots();
  // The host gets the whole text between the brackets, as before the attributes were split.
  const target = embedSource(node.attrs as EmbedAttrs);
  const ref = useRef<HTMLDivElement>(null);

  // A native listener: NodeViewWrapper puts TipTap's own onDragStart over any it is given.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onDragStart = (event: DragEvent) => {
      if (inEmbeddedEditor(event.target, element)) return;
      const pos = getPos();
      if (pos !== undefined) dragEmbed(editor, pos, event);
    };
    element.addEventListener("dragstart", onDragStart);
    return () => element.removeEventListener("dragstart", onDragStart);
  }, [editor, getPos]);

  return (
    <NodeViewWrapper ref={ref} data-type="embed" data-target={target} contentEditable={false}>
      {renderEmbed ? (
        renderEmbed({
          target,
          selected,
          editable: editor.isEditable,
          replaceWith: (content) => {
            const pos = getPos();
            if (pos === undefined || !editor.isEditable) return;
            const embed = editor.state.doc.nodeAt(pos);
            if (embed?.type.name !== "embed") return;
            editor
              .chain()
              .focus()
              .insertContentAt({ from: pos, to: pos + embed.nodeSize }, content)
              .run();
          },
        })
      ) : (
        <span>{`![[${target}]]`}</span>
      )}
    </NodeViewWrapper>
  );
}

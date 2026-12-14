import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { NodeViewWrapper } from "@tiptap/react";
import type { NodeViewProps } from "@tiptap/react";
import { useEffect, useRef } from "react";

import { embedSource } from "../../extensions/embed";
import type { EmbedAttrs } from "../../extensions/embed";
import { parseWikiLink } from "../../extensions/wiki-link";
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
  // that ends outside the editor never reaches the drop that clears `dragging`. A drop ends it
  // too: an embed removed during the drag fires its dragend where the document never hears it.
  const ended = new AbortController();
  const end = () => {
    ended.abort();
    setTimeout(() => {
      if (view.dragging === dragging) view.dragging = null;
    }, 50);
  };
  document.addEventListener("dragend", end, { signal: ended.signal });
  document.addEventListener("drop", end, { signal: ended.signal });
}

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
      const pos = getPos();
      if (pos !== undefined) dragEmbed(editor, pos, event);
    };
    element.addEventListener("dragstart", onDragStart);
    return () => element.removeEventListener("dragstart", onDragStart);
  }, [editor, getPos]);

  const onTargetChange = (next: string) => {
    const pos = getPos();
    if (pos === undefined) return;
    const { view } = editor;
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, parseWikiLink(next.trim())));
  };

  return (
    <NodeViewWrapper ref={ref} data-type="embed" data-target={target} contentEditable={false}>
      {renderEmbed ? (
        renderEmbed({
          target,
          selected,
          onTargetChange: editor.isEditable ? onTargetChange : undefined,
        })
      ) : (
        <span>{`![[${target}]]`}</span>
      )}
    </NodeViewWrapper>
  );
}

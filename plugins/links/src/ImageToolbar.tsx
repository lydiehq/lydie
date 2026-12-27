// Notion's toolbar on a picture: hovering an image narrower than its column (or selecting it)
// shows buttons in its top right corner that put it on the left, in the middle or on the right.
// A full-width image has nowhere to go, so it gets none.
import type { EditorOverlayProps } from "@lydie/plugin-api";
import { NodeSelection, setImageAlign } from "@lydie/plugin-api/editor";
import type { Editor, ImageAlign } from "@lydie/plugin-api/editor";
import {
  AlignCenterRegular,
  AlignLeftRegular,
  AlignRightRegular,
  Button,
  FloatingCard,
} from "@lydie/plugin-api/ui";
import { useEffect, useReducer, useRef, useState } from "react";

import { roomFor } from "./image-resize.ts";

const FRAME = "[data-image-frame]";
// Long enough to cross from the picture onto the toolbar, which is not inside it in the DOM.
const HIDE_DELAY = 150;

const ALIGNS: { align: ImageAlign; label: string; Icon: typeof AlignLeftRegular }[] = [
  { align: "left", label: "Align left", Icon: AlignLeftRegular },
  { align: "center", label: "Align center", Icon: AlignCenterRegular },
  { align: "right", label: "Align right", Icon: AlignRightRegular },
];

function selectedFrame(editor: Editor): HTMLElement | null {
  const { selection } = editor.state;
  if (!(selection instanceof NodeSelection)) return null;
  const dom = editor.view.nodeDOM(selection.from);
  if (!(dom instanceof HTMLElement)) return null;
  return dom.matches(FRAME) ? dom : dom.querySelector<HTMLElement>(FRAME);
}

// The image or embed whose view holds `frame`.
function imagePosOf(editor: Editor, frame: HTMLElement): number | null {
  let found: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type.name !== "image" && node.type.name !== "embed") return true;
    const dom = editor.view.nodeDOM(pos);
    if (dom && (dom === frame || dom.contains(frame))) found = pos;
    return false;
  });
  return found;
}

export function ImageToolbar({ editor }: EditorOverlayProps) {
  const [hovered, setHovered] = useState<HTMLElement | null>(null);
  // Redraws on every transaction while shown: the selection, a new width or alignment.
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  // The pointer leaving the picture hides the toolbar after a moment, unless it reaches it.
  const hide = useRef<{ keep(): void; leave(): void } | null>(null);

  useEffect(() => {
    const dom = editor.view.dom;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const keep = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const leave = () => {
      keep();
      timer = setTimeout(() => setHovered(null), HIDE_DELAY);
    };
    hide.current = { keep, leave };
    const onOver = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const frame = (event.target as Element | null)?.closest?.<HTMLElement>(FRAME);
      if (!frame || !dom.contains(frame)) return;
      keep();
      setHovered(frame);
    };
    const onOut = (event: PointerEvent) => {
      const frame = (event.target as Element | null)?.closest?.(FRAME);
      if (!frame || frame.contains(event.relatedTarget as Node | null)) return;
      leave();
    };
    dom.addEventListener("pointerover", onOver);
    dom.addEventListener("pointerout", onOut);
    editor.on("transaction", redraw);
    return () => {
      dom.removeEventListener("pointerover", onOver);
      dom.removeEventListener("pointerout", onOut);
      editor.off("transaction", redraw);
      keep();
      hide.current = null;
    };
  }, [editor]);

  if (editor.isDestroyed || !editor.isEditable) return null;
  const frame = (hovered?.isConnected ? hovered : null) ?? selectedFrame(editor);
  if (!frame || frame.getBoundingClientRect().width >= roomFor(frame) - 1) return null;
  const current: ImageAlign =
    frame.dataset.align === "center" || frame.dataset.align === "right"
      ? frame.dataset.align
      : "left";

  return (
    <FloatingCard
      anchor={() => (frame.isConnected ? frame.getBoundingClientRect() : null)}
      placement="inside"
      role="toolbar"
      aria-label="Image"
      data-testid="image-toolbar"
      className="w-auto flex-row items-center gap-0.5 rounded-lg p-0.5"
      onPointerEnter={() => hide.current?.keep()}
      onPointerLeave={() => hide.current?.leave()}
    >
      {ALIGNS.map(({ align, label, Icon }) => (
        <Button
          key={align}
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          aria-pressed={align === current}
          data-current={align === current ? "" : undefined}
          tooltipOptions={{ placement: "top", offset: 8, delay: 200 }}
          onPress={() => {
            const pos = imagePosOf(editor, frame);
            if (pos === null || align === current) return;
            const tr = editor.state.tr;
            if (setImageAlign(tr, pos, align)) editor.view.dispatch(tr);
          }}
        >
          <Icon aria-hidden />
        </Button>
      ))}
    </FloatingCard>
  );
}

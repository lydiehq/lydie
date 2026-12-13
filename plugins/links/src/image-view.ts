// Markdown images (`![alt](src)`) in the editor. A src that names an attachment by id
// (`attachment:<id>`, or an API attachment URL, as agents and hosted bodies write them) is shown
// through the attachment's URL; any other src is used as is. `![[file.png]]` embeds by name are
// EmbedBlock's.
import { attachmentIdIn, loadAttachmentUrl } from "@lydie/plugin-api";
import {
  Extension,
  Plugin,
  PluginKey,
  splitImageAlt,
  withImageWidth,
} from "@lydie/plugin-api/editor";
import type { ProseMirrorNode } from "@lydie/plugin-api/editor";

import { imageResizeGrips } from "./image-resize.ts";

type Resolve = (attachmentId: string) => Promise<string | null>;

// What an image shows for `src`: the src itself, or the attachment to resolve.
export function imageSource(src: string): { url: string } | { attachmentId: string } {
  const attachmentId = attachmentIdIn(src);
  return attachmentId ? { attachmentId } : { url: src };
}

// `resize`: what the grip on the image's edge calls with the new width (null: its own size).
// Without it (a read-only editor) there is no grip.
export function imageNodeView(
  node: ProseMirrorNode,
  resolve: Resolve,
  resize?: (width: number | null) => void,
) {
  const frame = document.createElement("div");
  frame.dataset.imageFrame = "";
  const img = document.createElement("img");
  frame.append(img);
  const grips = resize ? imageResizeGrips(frame, () => img, resize) : null;
  let shown: string | null = null;
  let cancel = () => {};
  const show = (next: ProseMirrorNode) => {
    const attrs = next.attrs as { src: string | null; alt: string | null; title: string | null };
    const { alt, width } = splitImageAlt(attrs.alt);
    img.alt = alt;
    img.style.width = width === null ? "" : `${width}px`;
    if (attrs.title) img.title = attrs.title;
    else img.removeAttribute("title");
    const src = attrs.src ?? "";
    if (src === shown) return;
    shown = src;
    cancel();
    cancel = () => {};
    const source = imageSource(src);
    if ("url" in source) {
      img.src = source.url;
      return;
    }
    img.removeAttribute("src");
    cancel = loadAttachmentUrl(resolve, source.attachmentId, (url) => {
      if (url) img.src = url;
    });
  };
  show(node);
  return {
    dom: frame,
    update(next: ProseMirrorNode) {
      if (next.type !== node.type) return false;
      show(next);
      return true;
    },
    stopEvent: (event: Event) => grips !== null && grips.contains(event.target as Node | null),
    ignoreMutation: () => true,
    destroy() {
      cancel();
    },
  };
}

export function attachmentImages(resolve: Resolve) {
  return Extension.create({
    name: "attachmentImages",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("attachmentImages"),
          props: {
            nodeViews: {
              image: (node, view, getPos) =>
                imageNodeView(
                  node,
                  resolve,
                  view.editable
                    ? (width) => {
                        const pos = getPos();
                        const current = pos === undefined ? null : view.state.doc.nodeAt(pos);
                        if (pos === undefined || current?.type.name !== "image") return;
                        const alt = withImageWidth(current.attrs.alt as string | null, width);
                        view.dispatch(
                          view.state.tr.setNodeMarkup(pos, undefined, {
                            ...current.attrs,
                            alt: alt || null,
                          }),
                        );
                      }
                    : undefined,
                ),
            },
          },
        }),
      ];
    },
  });
}

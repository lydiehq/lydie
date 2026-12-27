// Markdown images (`![alt](src)`) in the editor, shown through `loadImageUrl`: an attachment by id
// (`attachment:<id>`, or an API attachment URL, as agents and hosted bodies write them) through
// its file, a remote image through the cloud's image proxy. `![[file.png]]` embeds by name are
// EmbedBlock's.
import { loadImageUrl } from "@lydie/plugin-api";
import type { BackendAttachments } from "@lydie/plugin-api";
import {
  Extension,
  Plugin,
  PluginKey,
  splitImageAlt,
  withImageWidth,
} from "@lydie/plugin-api/editor";
import type { ProseMirrorNode } from "@lydie/plugin-api/editor";

import { imageResizeGrips } from "./image-resize.ts";

type Images = Pick<BackendAttachments, "url" | "remoteImageUrl">;

// `resize`: what the grip on the image's edge calls with the new width (null: its own size).
// Without it (a read-only editor) there is no grip.
export function imageNodeView(
  node: ProseMirrorNode,
  images: Images,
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
    const { alt, align, width } = splitImageAlt(attrs.alt);
    if (align === "center" || align === "right") frame.dataset.align = align;
    else delete frame.dataset.align;
    img.alt = alt;
    img.style.width = width === null ? "" : `${width}px`;
    if (attrs.title) img.title = attrs.title;
    else img.removeAttribute("title");
    const src = attrs.src ?? "";
    if (src === shown) return;
    shown = src;
    cancel();
    cancel = () => {};
    img.removeAttribute("src");
    cancel = loadImageUrl(images, src, (url) => {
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

export function attachmentImages(images: Images) {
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
                  images,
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

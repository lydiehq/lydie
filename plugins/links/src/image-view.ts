// Markdown images (`![alt](src)`) in the editor. A src that names an attachment by id
// (`attachment:<id>`, or an API attachment URL, as agents and hosted bodies write them) is shown
// through the attachment's URL; any other src is used as is. `![[file.png]]` embeds by name are
// EmbedBlock's.
import { attachmentIdIn, loadAttachmentUrl } from "@lydie/plugin-api";
import { Extension, Plugin, PluginKey } from "@lydie/plugin-api/editor";
import type { ProseMirrorNode } from "@lydie/plugin-api/editor";

type Resolve = (attachmentId: string) => Promise<string | null>;

// What an image shows for `src`: the src itself, or the attachment to resolve.
export function imageSource(src: string): { url: string } | { attachmentId: string } {
  const attachmentId = attachmentIdIn(src);
  return attachmentId ? { attachmentId } : { url: src };
}

export function imageNodeView(node: ProseMirrorNode, resolve: Resolve) {
  const img = document.createElement("img");
  let shown: string | null = null;
  let cancel = () => {};
  const show = (next: ProseMirrorNode) => {
    const attrs = next.attrs as { src: string | null; alt: string | null; title: string | null };
    img.alt = attrs.alt ?? "";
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
    dom: img,
    update(next: ProseMirrorNode) {
      if (next.type !== node.type) return false;
      show(next);
      return true;
    },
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
          props: { nodeViews: { image: (node) => imageNodeView(node, resolve) } },
        }),
      ];
    },
  });
}

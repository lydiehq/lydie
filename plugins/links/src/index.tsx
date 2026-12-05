import { definePlugin } from "@lydie/plugin-api";

import { EmbedBlock } from "./Embed.tsx";
import { LinkInteractions } from "./extension.ts";
import { attachmentImages } from "./image-view.ts";
import { LinkLayer } from "./LinkLayer.tsx";
import { ReadPreview } from "./ReadPreview.tsx";
import { syncedSlashItem, turnIntoSyncedAction } from "./synced-actions.tsx";

export const linksPlugin = definePlugin({
  id: "links",
  name: "Links",
  description:
    "Link popover (hover preview, follow, edit, unlink, convert), unresolved links, embeds and " +
    "synced blocks.",
  // A folder's link format for links it writes (`linkStyleOf`).
  permissions: ["vault"],
  activate(ctx) {
    ctx.editor.register({
      extensions: () => [
        LinkInteractions,
        attachmentImages((id) => ctx.app.backend.attachments.url(id)),
      ],
      overlay: LinkLayer,
      slashItems: () => [syncedSlashItem(ctx.app)],
      selectionActions: [turnIntoSyncedAction(ctx.app)],
    });
    ctx.links.register({
      id: "embed",
      kind: "embed",
      order: 100,
      match: () => true,
      component: EmbedBlock,
    });
    ctx.links.register({
      id: "preview",
      kind: "preview",
      order: 100,
      match: () => true,
      component: ReadPreview,
    });
  },
});

export default linksPlugin;

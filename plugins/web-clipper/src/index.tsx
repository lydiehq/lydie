import { definePlugin } from "@lydie/plugin-api";

import { ClipperSettingsPage } from "./ClipperSettingsPage.tsx";

export const webClipperPlugin = definePlugin({
  id: "web-clipper",
  name: "Web clipper",
  adminOnly: true,
  description: "Where pages saved with the web clipper land.",
  activate(ctx) {
    ctx.settings.register({
      id: "web-clipper",
      group: "Integrations",
      title: "Web clipper",
      order: 20,
      description: "Where pages saved with the web clipper land.",
      keywords: ["clips", "extension", "browser", "save"],
      sections: [
        {
          title: "Where clips land",
          keywords: [
            "inbox",
            "collection",
            "recipes",
            "articles",
            "videos",
            "posts",
            "bookmarks",
            "selections",
            "match fields",
          ],
        },
      ],
      component: ClipperSettingsPage,
    });
  },
});

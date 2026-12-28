import { definePlugin } from "@lydie/plugin-api";
import { QuestionRegular, Refresh2Regular } from "@lydie/plugin-api/ui";

import { ChangelogButton } from "./ChangelogButton.tsx";
import { ChangelogView } from "./ChangelogView.tsx";
import { runUpdateCommand, UPDATE_COMMAND_TITLE, updateCommandTitle } from "./update-command.ts";
import { createOfferStore } from "./update-offer.ts";
import type { OfferStore } from "./update-offer.ts";
import { updateButton } from "./UpdateButton.tsx";

export const changelogPlugin = definePlugin({
  id: "changelog",
  name: "Changelog",
  description: "What's new in Lydie, and new versions to install, from the sidebar's footer.",
  // The updater, for the footer's "Restart to update".
  permissions: ["device"],
  activate(ctx) {
    const updater = ctx.app.updater;
    let offers: OfferStore | null = null;
    if (updater) {
      offers = createOfferStore(updater);
      ctx.statusBar.register({
        id: "changelog.update",
        align: "left",
        order: -5,
        component: updateButton(offers),
      });
      ctx.commands.register({
        id: "changelog.update",
        title: UPDATE_COMMAND_TITLE,
        paletteTitle: () => updateCommandTitle(updater.state()),
        keywords: ["update", "upgrade", "version", "install", "restart"],
        icon: <Refresh2Regular />,
        group: "General",
        bindable: false,
        run: ({ app }) =>
          runUpdateCommand({
            updater,
            notify: (toast) => app.notify(toast),
            openUrl: (url) => void window.open(url, "_blank", "noopener,noreferrer"),
          }),
      });
    }
    for (const path of ["/changelog", "/changelog/:id"]) {
      ctx.views.register({
        path,
        component: ChangelogView,
        title: "What's new",
        icon: <QuestionRegular />,
      });
    }
    // First in the sidebar footer's row, before the sync state.
    ctx.statusBar.register({
      id: "changelog",
      align: "left",
      order: -10,
      component: ChangelogButton,
    });
    ctx.commands.register({
      id: "changelog.open",
      title: "What's new",
      icon: <QuestionRegular />,
      group: "Navigation",
      bindable: false,
      run: ({ app }) => app.open("/changelog", { mode: "tab" }),
    });
    return () => offers?.dispose();
  },
});

export default changelogPlugin;

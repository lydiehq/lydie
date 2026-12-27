import { definePlugin, TEMPLATES } from "@lydie/plugin-api";
import { AddSquareRegular } from "@lydie/plugin-api/ui";

import { installTemplate } from "./install.ts";
import { InstallDialog } from "./InstallDialog.tsx";
import type { InstallProps } from "./InstallDialog.tsx";
import { clearPending, readPending, resumeOf } from "./pending.ts";

export { contentsOf } from "./InstallDialog.tsx";
export type { InstallProps } from "./InstallDialog.tsx";

// `template/<slug>`, below the app's base (and a hosted workspace's prefix).
const PATH = /^template\/([a-z0-9][a-z0-9-]{0,63})\/?$/;

export const templatesPlugin = definePlugin({
  id: "templates",
  name: "Templates",
  description:
    "Adds a template (a reading list, …) to a workspace, from a link or the command menu.",
  // The account's workspaces, to add a template to another one, and the sign-in.
  permissions: ["account"],
  activate(ctx) {
    const { app } = ctx;
    ctx.overlays.register({
      id: "templates.install",
      component: InstallDialog,
      url: {
        path: (props) => `template/${(props as InstallProps).slug}`,
        parse: (path): InstallProps | null => {
          const match = PATH.exec(path.replace(/^\//, ""));
          return match ? { slug: match[1]! } : null;
        },
      },
    });
    for (const template of TEMPLATES) {
      ctx.commands.register({
        id: `templates.add.${template.slug}`,
        title: `Add template: ${template.title}`,
        icon: <AddSquareRegular />,
        group: "Document",
        bindable: false,
        run: () => app.overlays.open("templates.install", { slug: template.slug }),
      });
    }

    // A request from before a sign-in or a move to another workspace (`pending.ts`).
    const resume = () => {
      const pending = readPending(app.storage);
      if (!pending) return;
      const signedIn = app.services?.account?.state.get().status === "signed-in";
      const action = resumeOf(pending, app.workspace.workspaceId, signedIn);
      if (action === "leave") return;
      clearPending(app.storage);
      if (action === "install") {
        void installTemplate(app, pending.slug).then(
          () => app.notify({ title: "Template added", kind: "success" }),
          () => app.overlays.open("templates.install", { slug: pending.slug }),
        );
      } else if (action === "dialog") {
        app.overlays.open("templates.install", { slug: pending.slug });
      }
    };
    queueMicrotask(resume);
    // A sign-in that does not reload the window.
    const account = app.services?.account;
    let signedIn = account?.state.get().status === "signed-in";
    const off = account?.state.subscribe(() => {
      const now = account.state.get().status === "signed-in";
      if (now && !signedIn) resume();
      signedIn = now;
    });
    return () => off?.();
  },
});

export default templatesPlugin;

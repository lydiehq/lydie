import { definePlugin } from "@lydie/plugin-api";
import { teamspacesShown } from "@lydie/plugin-api/hosted";
import { ArrowRightUpRegular, UserAddRegular } from "@lydie/plugin-api/ui";

import { MembersPage } from "./MembersPage.tsx";
import { MoveToSpaceDialog } from "./MoveToSpaceDialog.tsx";
import { SpacesTree } from "./SpacesTree.tsx";
import { TeamspacesPage } from "./TeamspacesPage.tsx";

export const teamPlugin = definePlugin({
  id: "team",
  name: "Team",
  description: "Members and invitations of a cloud workspace, and its sections in the sidebar.",
  permissions: ["account"],
  activate(ctx) {
    const { app } = ctx;
    // The window's scope is fixed for its lifetime.
    const hosted = app.services?.account?.scope.kind === "hosted";
    // Whether teamspaces show (`teamspacesShown`), for the menus and the settings navigation, which
    // ask synchronously: the workspace's teamspaces, kept loaded while the plugin is active in a
    // hosted window. A local workspace has none.
    const teamspaces = hosted
      ? app.backend.live("workspace.teamspaces", { workspaceId: app.workspace.workspaceId })
      : null;
    const shown = () => teamspacesShown(teamspaces?.getSnapshot().data ?? []);
    // The hosted workspace's pages grouped by space, in place of the flat tree, only while
    // teamspaces show: hidden, the workspace is one tree, as a folder is.
    let unregisterSpaces: (() => void) | null = null;
    const syncSpaces = () => {
      const want = hosted && shown();
      if (want && !unregisterSpaces) {
        unregisterSpaces = ctx.sidebar.register({
          id: "spaces",
          order: 10,
          fill: true,
          replaces: ["documents"],
          component: SpacesTree,
        });
      } else if (!want && unregisterSpaces) {
        unregisterSpaces();
        unregisterSpaces = null;
      }
    };
    const unwatch = teamspaces?.subscribe(syncSpaces);
    syncSpaces();
    ctx.settings.register({
      id: "members",
      group: "Workspace",
      title: "Members",
      order: 20,
      description: "Who is in this workspace, their roles, and invitations.",
      keywords: ["people", "roles", "admin", "guest", "owner", "transfer"],
      sections: [{ title: "Invitations", keywords: ["invite people", "pending"] }],
      component: MembersPage,
    });
    ctx.settings.register({
      id: "teamspaces",
      group: "Workspace",
      title: "Teamspaces",
      order: 30,
      description: "Groups of pages and the people who work on them.",
      keywords: ["teams", "spaces", "visibility", "open", "closed", "private"],
      when: shown,
      component: TeamspacesPage,
    });
    ctx.overlays.register({ id: "team.moveToSpace", component: MoveToSpaceDialog });
    ctx.documentMenu.register({
      id: "team.moveToSpace",
      label: "Move to teamspace…",
      icon: <ArrowRightUpRegular />,
      group: "move",
      order: 50,
      when: (doc) => hosted && doc.parentId === null && shown(),
      run: (doc) => app.overlays.open("team.moveToSpace", doc),
    });
    ctx.commands.register({
      id: "team.invite",
      title: "Invite people",
      icon: <UserAddRegular />,
      group: "Team",
      bindable: false,
      when: () => hosted,
      run: () => app.overlays.open("settings", { page: "members" }),
    });
    return unwatch;
  },
});

export default teamPlugin;

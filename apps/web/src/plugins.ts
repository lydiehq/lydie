import { accountPlugin } from "@lydie/plugin-account";
import type { HostServices, PluginDef } from "@lydie/plugin-api";
import { backlinksPlugin } from "@lydie/plugin-backlinks";
import { changelogPlugin } from "@lydie/plugin-changelog";
import { chatsPlugin } from "@lydie/plugin-chats";
import { connectorsPlugin } from "@lydie/plugin-connectors";
import { databasesPlugin } from "@lydie/plugin-databases";
import { documentTreePlugin } from "@lydie/plugin-document-tree";
import { editorViewPlugin } from "@lydie/plugin-editor-view";
import { exportPlugin } from "@lydie/plugin-export";
import { feedbackPlugin } from "@lydie/plugin-feedback";
import { homePlugin } from "@lydie/plugin-home";
import { importEvernotePlugin } from "@lydie/plugin-import-evernote";
import { importMarkdownPlugin } from "@lydie/plugin-import-markdown";
import { importNotionPlugin } from "@lydie/plugin-import-notion";
import { linksPlugin } from "@lydie/plugin-links";
import { mdxComponentsPlugin } from "@lydie/plugin-mdx-components";
import { mentionsPlugin } from "@lydie/plugin-mentions";
import { mermaidPlugin } from "@lydie/plugin-mermaid";
import { outlinePlugin } from "@lydie/plugin-outline";
import { pageDecorPlugin } from "@lydie/plugin-page-decor";
import { propertiesPlugin } from "@lydie/plugin-properties";
import { quickCapturePlugin } from "@lydie/plugin-quick-capture";
import { quickSwitcherPlugin } from "@lydie/plugin-quick-switcher";
import { searchPlugin } from "@lydie/plugin-search";
import { slashMenuPlugin } from "@lydie/plugin-slash-menu";
import { tasksPlugin } from "@lydie/plugin-tasks";
import { templatesPlugin } from "@lydie/plugin-templates";
import { threadsPlugin } from "@lydie/plugin-threads";
import { trashPlugin } from "@lydie/plugin-trash";
import { versionsPlugin } from "@lydie/plugin-versions";
import { vimPlugin } from "@lydie/plugin-vim";
import { webClipperPlugin } from "@lydie/plugin-web-clipper";
import { widgetsPlugin } from "@lydie/plugin-widgets";

import { lazyPlugin } from "./lazy-plugin.ts";

// `PluginDef.adminOnly` plugins are not out yet: loaded only for a Lydie admin
// (`AccountUser.admin`), and in the end-to-end builds. For everyone else they are not started and
// not listed in Settings → Plugins.
export function pluginsFor(services: HostServices): PluginDef[] {
  if (import.meta.env.VITE_LYDIE_E2E === "1") return plugins;
  const state = services.account?.state.get();
  const admin = state !== undefined && state.status !== "signed-out" && state.user.admin === true;
  return admin ? plugins : plugins.filter((plugin) => !plugin.adminOnly);
}

// Their own chunks: the settings window and the hosted team, sharing and publishing UIs.
const settingsPlugin = lazyPlugin(
  {
    id: "settings",
    name: "Settings",
    description: "The settings window and its general pages.",
    essential: true,
    permissions: ["account", "vault", "device", "plugins"],
  },
  () => import("@lydie/plugin-settings").then((m) => m.settingsPlugin),
);
const teamPlugin = lazyPlugin(
  {
    id: "team",
    name: "Team",
    description: "Members and invitations of a cloud workspace, and its sections in the sidebar.",
    permissions: ["account"],
  },
  () => import("@lydie/plugin-team").then((m) => m.teamPlugin),
);
const sharingPlugin = lazyPlugin(
  {
    id: "sharing",
    name: "Sharing",
    description: "Share pages with people and guests, and publish them to the web.",
    permissions: ["account"],
  },
  () => import("@lydie/plugin-sharing").then((m) => m.sharingPlugin),
);
const publishingPlugin = lazyPlugin(
  {
    id: "publishing",
    name: "Publishing",
    description: "Publish documents to GitHub, WordPress and webhooks.",
    permissions: ["account"],
  },
  () => import("@lydie/plugin-publishing").then((m) => m.publishingPlugin),
);

// Design explorations, linked from the bottom of the sidebar; never in a production build.
const devPlugins = import.meta.env.DEV
  ? [
      lazyPlugin(
        {
          id: "playground",
          name: "Playground",
          description: "Design explorations, in development builds only.",
        },
        () => import("./playground/playground-plugin.tsx").then((m) => m.playgroundPlugin),
      ),
    ]
  : [];

// The built-in feature set, in activation order.
export const plugins: PluginDef[] = [
  documentTreePlugin,
  editorViewPlugin,
  linksPlugin,
  propertiesPlugin,
  databasesPlugin,
  connectorsPlugin,
  searchPlugin,
  quickSwitcherPlugin,
  homePlugin,
  trashPlugin,
  backlinksPlugin,
  slashMenuPlugin,
  outlinePlugin,
  threadsPlugin,
  mdxComponentsPlugin,
  mermaidPlugin,
  widgetsPlugin,
  versionsPlugin,
  pageDecorPlugin,
  quickCapturePlugin,
  chatsPlugin,
  mentionsPlugin,
  settingsPlugin,
  importNotionPlugin,
  importEvernotePlugin,
  importMarkdownPlugin,
  accountPlugin,
  teamPlugin,
  sharingPlugin,
  publishingPlugin,
  exportPlugin,
  changelogPlugin,
  feedbackPlugin,
  templatesPlugin,
  vimPlugin,
  tasksPlugin,
  webClipperPlugin,
  ...devPlugins,
];

// For a workspace that is only being tried (`try.tsx`): without what needs an account, talks to
// us, brings a person's own notes in, or is not out yet.
const NOT_IN_TRY = new Set([
  "account",
  "team",
  "sharing",
  "publishing",
  "chats",
  "feedback",
  "changelog",
  "import-notion",
  "import-evernote",
  "import-markdown",
  "playground",
]);

export const tryPlugins: PluginDef[] = plugins.filter((plugin) => !NOT_IN_TRY.has(plugin.id));

// Chats with agents: a conversation with a coding agent that runs on this computer (Claude Code,
// Codex, …) and works on the workspace through Lydie's MCP tools. A chat is not a page: it has a
// tab and a row in the sidebar's "Chats" section, and the desktop shell keeps it and starts the
// agents (`app.services.agents`).
import { definePlugin } from "@lydie/plugin-api";
import type { SettingsPageDef } from "@lydie/plugin-api";
import { AddRegular, Chat3Regular } from "@lydie/plugin-api/ui";

import { chatIdOf, newChat, saveAsPage } from "./chat.ts";
import { ChatDock } from "./Dock.tsx";
import { RevealOverlay, WritingTabTitle } from "./Follow.tsx";
import {
  AskBox,
  ChatsSettingsPage,
  ChatStart,
  ChatView,
  preloadChatsUi,
  WritingView,
} from "./lazy.tsx";
import { ChatsOffer } from "./Offer.tsx";
import { revealExtension } from "./reveal.ts";
import { ChatsSection } from "./Sidebar.tsx";
import { ChatTabTitle } from "./TabTitle.tsx";

const settingsPage: SettingsPageDef = {
  id: "chats",
  group: "App",
  title: "Chats",
  order: 25,
  description: "Chats with the agents on this computer.",
  keywords: ["agent", "ai", "claude", "codex", "chatgpt", "gemini", "acp"],
  when: (app) => Boolean(app.services?.agents),
  component: ChatsSettingsPage,
};

export const chatsPlugin = definePlugin({
  id: "chats",
  name: "Chats",
  adminOnly: true,
  description: "Talk to an agent on this computer about your notes, and watch it work in them.",
  optIn: true,
  permissions: ["agents"],
  // Off, it is still found: its page in Settings holds the switch, and the sidebar offers it
  // where an agent is on this computer.
  whenOff(ctx) {
    ctx.settings.register(settingsPage);
    ctx.notices.register({ id: "chats.offer", order: 20, component: ChatsOffer });
  },
  activate(ctx) {
    if (ctx.app.services?.agents) preloadChatsUi();
    ctx.views.register({
      path: "/chats/:id",
      component: ChatView,
      tabTitle: ChatTabTitle,
    });
    // Following the agent: the tab of a page it is still writing, and the reveal of its text.
    ctx.views.register({
      path: "/chats/writing/*",
      component: WritingView,
      tabTitle: WritingTabTitle,
    });
    ctx.editor.register({ extensions: () => [revealExtension], overlay: RevealOverlay });
    // The home page (the new-tab page) leads with a box to ask an agent, where agents can run.
    ctx.home.register({
      id: "chats.start",
      order: 10,
      when: (app) => Boolean(app.services?.agents),
      component: ChatStart,
    });
    // Chats minimized into the window's corner.
    ctx.layers.register({ id: "chats.dock", component: ChatDock });
    // Under the documents (10), above the trash (900). Not there without agents.
    ctx.sidebar.register({
      id: "chats",
      title: "Chats",
      order: 20,
      actions: [{ label: "New chat", icon: <AddRegular />, run: newChat }],
      component: ChatsSection,
    });
    ctx.commands.register({
      id: "chats.new",
      title: "New chat",
      icon: <Chat3Regular />,
      group: "General",
      // Only where an agent can be started.
      when: (app) => Boolean(app.services?.agents),
      run: ({ app }) => newChat(app),
    });
    // Ask from anywhere, about the page that is open: the chat it starts docks in the corner.
    ctx.overlays.register({ id: "chats.ask", component: AskBox });
    ctx.commands.register({
      id: "chats.ask",
      title: "Ask an agent about this page",
      icon: <Chat3Regular />,
      group: "General",
      keybinding: "Mod+J",
      when: (app) => Boolean(app.services?.agents),
      run: ({ app }) => app.overlays.open("chats.ask"),
    });
    ctx.commands.register({
      id: "chats.saveAsPage",
      title: "Save chat as page",
      icon: <Chat3Regular />,
      group: "General",
      when: (app) => Boolean(app.services?.agents) && chatIdOf(app.activeTab()?.path) !== null,
      async run({ app }) {
        const agents = app.services?.agents;
        const chatId = chatIdOf(app.activeTab()?.path);
        if (!agents || !chatId) return;
        await saveAsPage(app, agents, chatId).catch((error: unknown) =>
          app.notify({
            title: "Could not save the chat as a page",
            description: error instanceof Error ? error.message : String(error),
            kind: "error",
          }),
        );
      },
    });
    ctx.settings.register(settingsPage);
  },
});

export default chatsPlugin;

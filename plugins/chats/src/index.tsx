// Chats with agents: a conversation with a coding agent that runs on this computer (Claude Code,
// Codex, …) and works on the workspace through Lydie's MCP tools. A chat is not a page: it has a
// tab and a row in the sidebar's "Chats" section, and the desktop shell keeps it and starts the
// agents (`app.services.agents`).
import { definePlugin } from "@lydie/plugin-api";
import { AddRegular, Chat3Regular } from "@lydie/plugin-api/ui";

import { AskBox } from "./Ask.tsx";
import { AgentCarets } from "./Carets.tsx";
import { chatIdOf, newChat, saveAsPage } from "./chat.ts";
import { ChatTabTitle, ChatView } from "./ChatView.tsx";
import { ChatDock } from "./Dock.tsx";
import { RevealOverlay, WritingTabTitle, WritingView } from "./Follow.tsx";
import { revealExtension } from "./reveal.ts";
import { ChatsSettingsPage } from "./SettingsPage.tsx";
import { ChatsSection } from "./Sidebar.tsx";
import { ChatStart } from "./Start.tsx";

export const chatsPlugin = definePlugin({
  id: "chats",
  name: "Chats",
  description: "Talk to an agent on this computer about your notes, and watch it work in them.",
  permissions: ["agents"],
  activate(ctx) {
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
    // The agents' carets: wherever each working agent's attention is.
    ctx.layers.register({ id: "chats.carets", component: AgentCarets });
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
    ctx.settings.register({
      id: "chats",
      group: "App",
      title: "Chats",
      order: 25,
      description: "The agents you can chat with, and their API keys.",
      keywords: ["agent", "claude", "codex", "chatgpt", "gemini", "api key", "byok", "acp"],
      when: (app) => Boolean(app.services?.agents),
      component: ChatsSettingsPage,
    });
  },
});

export default chatsPlugin;

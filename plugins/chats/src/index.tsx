// Chats with agents: a page with a `chat` property is a conversation with a coding agent that runs
// on this computer (Claude Code, Codex, …) and works on the workspace through Lydie's MCP tools.
// The desktop shell starts the agents (`app.services.agents`); this is the page and its commands.
import { definePlugin } from "@lydie/plugin-api";
import { Chat3Regular } from "@lydie/plugin-api/ui";

import { DEFAULT_AGENT, LAST_AGENT_KEY, newChat } from "./chat.ts";
import { ChatBody } from "./ChatBody.tsx";
import { RevealOverlay, WritingTabTitle, WritingView } from "./Follow.tsx";
import { revealExtension } from "./reveal.ts";
import { ChatsSettingsPage } from "./SettingsPage.tsx";

export const chatsPlugin = definePlugin({
  id: "chats",
  name: "Chats",
  description:
    "Talk to an agent on this computer about your notes, in a page that keeps the conversation.",
  permissions: ["agents"],
  activate(ctx) {
    ctx.documents.register({ id: "chat", slot: "body", component: ChatBody });
    // Following the agent: the tab of a page it is still writing, and the reveal of its text.
    ctx.views.register({
      path: "/chats/writing/*",
      component: WritingView,
      tabTitle: WritingTabTitle,
    });
    ctx.editor.register({ extensions: () => [revealExtension], overlay: RevealOverlay });
    ctx.commands.register({
      id: "chats.new",
      title: "New chat",
      icon: <Chat3Regular />,
      group: "Document",
      // Only where an agent can be started; a chat's page still opens anywhere.
      when: (app) => Boolean(app.services?.agents),
      async run({ app }) {
        try {
          // The agent picked last, if this device still offers it.
          const list = (await app.services?.agents?.list().catch(() => [])) ?? [];
          const last = app.storage.get<string>(LAST_AGENT_KEY);
          await newChat(
            app,
            list.find((a) => a.id === last)?.id ?? list[0]?.id ?? last ?? DEFAULT_AGENT,
          );
        } catch (error) {
          app.notify({
            title: "Could not start a chat",
            description: error instanceof Error ? error.message : String(error),
            kind: "error",
          });
        }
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

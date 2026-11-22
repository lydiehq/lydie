// The sidebar's "Chats" section, under the documents: the workspace's chats, newest first.
import { PageLink, useActiveTab, useApp, useObservable } from "@lydie/plugin-api";
import type { AgentsApi, ChatSummary } from "@lydie/plugin-api/hosted";
import { Chat3Regular, ContextMenu, sidebarItemStyles } from "@lydie/plugin-api/ui";
import { useState } from "react";

import { chatIdOf, chatPath, newChat, saveAsPage } from "./chat.ts";

// More than this many are behind "Show all".
const SHOWN = 6;

function ChatRow({
  chat,
  current,
  agents,
}: {
  chat: ChatSummary;
  current: boolean;
  agents: AgentsApi;
}) {
  const app = useApp();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const remove = async () => {
    const sure = await app.confirm({
      message: `Delete “${chat.title}”?`,
      detail:
        "What was said in it is deleted. The pages its agent wrote or changed stay as they are.",
      confirmLabel: "Delete chat",
      destructive: true,
    });
    if (!sure) return;
    agents.remove(chat.id).catch((error: unknown) =>
      app.notify({
        title: "Could not delete the chat",
        description: error instanceof Error ? error.message : String(error),
        kind: "error",
      }),
    );
  };
  return (
    <li>
      <PageLink
        path={chatPath(chat.id)}
        title={chat.title}
        aria-current={current ? "page" : undefined}
        className={sidebarItemStyles({ isCurrent: current, className: "mx-2 gap-1.5 px-1.5" })}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        <Chat3Regular aria-hidden className="size-4 shrink-0 text-gray-500" />
        <span className="truncate">{chat.title}</span>
      </PageLink>
      {menu && (
        <ContextMenu
          position={menu}
          label={chat.title}
          items={[
            { id: "open-tab", label: "Open in new tab" },
            { id: "save", label: "Save as page" },
            { type: "separator", id: "separator" },
            { id: "delete", label: "Delete chat", danger: true },
          ]}
          onAction={(id) => {
            if (id === "open-tab") app.open(chatPath(chat.id), { mode: "tab" });
            if (id === "save") {
              saveAsPage(app, agents, chat.id).catch((error: unknown) =>
                app.notify({
                  title: "Could not save the chat as a page",
                  description: error instanceof Error ? error.message : String(error),
                  kind: "error",
                }),
              );
            }
            if (id === "delete") void remove();
          }}
          onClose={() => setMenu(null)}
        />
      )}
    </li>
  );
}

export function ChatsSection() {
  const app = useApp();
  const agents = app.services?.agents;
  const chats = useObservable(agents?.chats);
  const active = chatIdOf(useActiveTab()?.path);
  const [all, setAll] = useState(false);
  // No agents here (the web app, a cloud workspace): no section.
  if (!agents) return null;
  const list = chats ?? [];
  const shown = all ? list : list.slice(0, SHOWN);
  return (
    <ul aria-label="Chats" className="flex max-h-72 flex-col overflow-y-auto">
      {shown.map((chat) => (
        <ChatRow key={chat.id} chat={chat} current={chat.id === active} agents={agents} />
      ))}
      {list.length === 0 && (
        <li>
          <button
            type="button"
            className={sidebarItemStyles({
              className: "mx-2 w-[calc(100%-1rem)] gap-1.5 px-1.5 text-gray-500",
            })}
            onClick={() => void newChat(app, agents).catch(() => {})}
          >
            <Chat3Regular aria-hidden className="size-4 shrink-0" />
            Ask an agent about your notes
          </button>
        </li>
      )}
      {list.length > SHOWN && (
        <li>
          <button
            type="button"
            className={sidebarItemStyles({
              className: "mx-2 w-[calc(100%-1rem)] px-1.5 text-xs font-normal text-gray-500",
            })}
            onClick={() => setAll(!all)}
          >
            {all ? "Show fewer" : `Show all ${list.length}`}
          </button>
        </li>
      )}
    </ul>
  );
}

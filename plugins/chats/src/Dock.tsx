// Chats kept small in the window's bottom right corner, over whatever the tabs show: one open
// as a small window, the others as bars beside it. A chat gets here with "Minimize" in its tab.
import { useApp, useDeviceSetting, useObservable } from "@lydie/plugin-api";
import type { AgentsApi, ChatSummary } from "@lydie/plugin-api/hosted";
import {
  Button,
  Chat3Regular,
  CloseRegular,
  FullscreenRegular,
  MinimizeRegular,
} from "@lydie/plugin-api/ui";

import { chatPath } from "./chat.ts";
import { Chat } from "./ChatView.tsx";
import { dockKey, existing, toggle, undock } from "./dock.ts";
import type { Docked } from "./dock.ts";

export function ChatDock() {
  const agents = useApp().services?.agents;
  if (!agents) return null;
  return <Dock agents={agents} />;
}

function Dock({ agents }: { agents: AgentsApi }) {
  const app = useApp();
  const [docked, setDocked] = useDeviceSetting<Docked[]>(dockKey(app.workspace.workspaceId), []);
  const chats = useObservable(agents.chats)!;
  if (docked.length === 0) return null;
  // Deleted chats leave the corner (once the list of chats is here to say so).
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  const shown = chats.length > 0 ? existing(docked, new Set(byId.keys())) : [];
  if (shown.length === 0) return null;

  return (
    <section
      aria-label="Docked chats"
      className="pointer-events-none fixed right-4 bottom-4 z-40 flex max-w-[calc(100vw-2rem)] flex-row-reverse items-end gap-2"
    >
      {shown.toReversed().map((item) => {
        const chat = byId.get(item.id)!;
        const controls = {
          onToggle: () => setDocked(toggle(docked, item.id)),
          onClose: () => setDocked(undock(docked, item.id)),
          onExpand: () => {
            setDocked(undock(docked, item.id));
            app.open(chatPath(item.id), { mode: "tab" });
          },
        };
        return item.open ? (
          <DockedChat key={item.id} chat={chat} agents={agents} {...controls} />
        ) : (
          <DockedBar key={item.id} chat={chat} {...controls} />
        );
      })}
    </section>
  );
}

type Controls = { onToggle: () => void; onClose: () => void; onExpand: () => void };

const SURFACE =
  "pointer-events-auto border border-gray-950/10 bg-elevated shadow-popover motion-reduce:animate-none";

// A docked chat closed to its bar: its title; a click opens it.
function DockedBar({ chat, onToggle, onClose }: { chat: ChatSummary } & Controls) {
  return (
    <div
      className={`${SURFACE} flex h-9 w-52 animate-in items-center rounded-lg pr-1 pl-1 duration-200 fade-in slide-in-from-bottom-2`}
    >
      <button
        type="button"
        aria-expanded={false}
        className="flex h-full min-w-0 grow items-center gap-1.5 rounded-md px-1.5 text-left text-[0.8125rem] font-medium text-gray-700 outline-none hover:text-gray-950"
        onClick={onToggle}
      >
        <Chat3Regular aria-hidden className="size-4 shrink-0 text-gray-500" />
        <span className="truncate">{chat.title}</span>
      </button>
      <Button
        size="icon-2xs"
        variant="ghost"
        tooltip="Remove from the corner"
        aria-label="Remove from the corner"
        onPress={onClose}
      >
        <CloseRegular />
      </Button>
    </div>
  );
}

// The open one: a small window with the whole chat in it.
function DockedChat({
  chat,
  agents,
  onToggle,
  onClose,
  onExpand,
}: { chat: ChatSummary; agents: AgentsApi } & Controls) {
  return (
    <section
      aria-label={chat.title}
      className={`${SURFACE} flex h-[min(34rem,calc(100vh-6rem))] w-[23.5rem] max-w-full animate-in flex-col overflow-hidden rounded-xl duration-200 fade-in slide-in-from-bottom-3 zoom-in-95`}
    >
      <header className="flex h-10 shrink-0 items-center gap-0.5 border-b border-gray-950/6 pr-1.5 pl-3">
        <h2 className="min-w-0 grow truncate text-[0.8125rem] font-medium text-gray-900">
          {chat.title}
        </h2>
        <Button
          size="icon-2xs"
          variant="ghost"
          tooltip="Open as a tab"
          aria-label="Open as a tab"
          onPress={onExpand}
        >
          <FullscreenRegular />
        </Button>
        <Button
          size="icon-2xs"
          variant="ghost"
          tooltip="Minimize"
          aria-label="Minimize"
          onPress={onToggle}
        >
          <MinimizeRegular />
        </Button>
        <Button
          size="icon-2xs"
          variant="ghost"
          tooltip="Remove from the corner"
          aria-label="Remove from the corner"
          onPress={onClose}
        >
          <CloseRegular />
        </Button>
      </header>
      <Chat chatId={chat.id} agents={agents} compact />
    </section>
  );
}

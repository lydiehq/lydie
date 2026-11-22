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
import { useRef, useState } from "react";

import { chatPath } from "./chat.ts";
import { Chat } from "./ChatView.tsx";
import { DEFAULT_SIZE, dockKey, existing, resized, SIZE_KEY, toggle, undock } from "./dock.ts";
import type { Docked, Size } from "./dock.ts";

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

// The edge is the shadow's hairline, with no border beside it. The enter animations set
// `animation-duration`, not `duration-*`: that is a transition on every property, which would
// make the window trail behind its edges while it is resized.
const SURFACE = "pointer-events-auto bg-elevated motion-reduce:animate-none";

// A docked chat closed to its bar: its title; a click opens it.
function DockedBar({ chat, onToggle, onClose }: { chat: ChatSummary } & Controls) {
  return (
    <div
      className={`${SURFACE} flex h-9 w-52 animate-in items-center rounded-lg pr-1 pl-1 shadow-popover animation-duration-200 fade-in slide-in-from-bottom-2`}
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

const HANDLES = [
  {
    edge: "top",
    label: "Resize from the top",
    className: "inset-x-3 top-0 h-1.5 cursor-ns-resize",
  },
  {
    edge: "left",
    label: "Resize from the left",
    className: "inset-y-3 left-0 w-1.5 cursor-ew-resize",
  },
  {
    edge: "corner",
    label: "Resize from the corner",
    className: "top-0 left-0 size-5 cursor-nwse-resize",
  },
] as const;

// The open one: a small window with the whole chat in it.
function DockedChat({
  chat,
  agents,
  onToggle,
  onClose,
  onExpand,
}: { chat: ChatSummary; agents: AgentsApi } & Controls) {
  const [saved, setSaved] = useDeviceSetting<Size | null>(SIZE_KEY, null);
  // The size while an edge is dragged; kept for the device when the drag ends.
  const [dragged, setDragged] = useState<Size | null>(null);
  const drag = useRef<{ x: number; y: number; from: Size } | null>(null);
  const size = dragged ?? saved ?? DEFAULT_SIZE;

  return (
    <section
      aria-label={chat.title}
      style={{
        width: `min(${size.width}px, calc(100vw - 2rem))`,
        height: `min(${size.height}px, calc(100vh - 6rem))`,
      }}
      className={`${SURFACE} relative flex animate-in flex-col overflow-hidden rounded-xl shadow-dialog animation-duration-200 fade-in slide-in-from-bottom-3 zoom-in-95`}
    >
      {HANDLES.map((handle) => (
        <div
          key={handle.edge}
          aria-hidden
          title={handle.label}
          className={`absolute z-20 touch-none ${handle.className}`}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { x: event.clientX, y: event.clientY, from: size };
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start) return;
            setDragged(
              resized(start.from, handle.edge, event.clientX - start.x, event.clientY - start.y, {
                width: window.innerWidth - 32,
                height: window.innerHeight - 96,
              }),
            );
          }}
          onPointerUp={() => {
            drag.current = null;
            if (dragged) setSaved(dragged);
            setDragged(null);
          }}
          onPointerCancel={() => {
            drag.current = null;
            setDragged(null);
          }}
          // Back to the size it comes with.
          onDoubleClick={() => setSaved(null)}
        />
      ))}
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

/* oxlint-disable jsx-a11y/prefer-tag-over-role -- a <dialog> brings its own backdrop and focus handling; this box closes on a click outside */
// Ask from anywhere: a small box over whatever is on screen, pointing at the page that is open.
// The message starts a chat, which goes to the window's corner, so the page stays in view while
// the agent works on it.
import { docIdOf, useApp, useDeviceSetting, useQuerySelect } from "@lydie/plugin-api";
import type { AgentInfo, AgentsApi, ChatMention } from "@lydie/plugin-api/hosted";
import { useEffect, useRef, useState } from "react";

import { LAST_AGENT_KEY, startingAgent } from "./chat.ts";
import { Composer } from "./Composer.tsx";
import { dock, dockKey } from "./dock.ts";
import type { Docked } from "./dock.ts";
import { mentionItems, mentionsIn, mentionText } from "./mentions.ts";
import { startChat } from "./start-chat.ts";
import type { Started } from "./start-chat.ts";
import { LAST_OPTIONS_KEY } from "./Start.tsx";

export function AskBox({ close }: { close: () => void; props: unknown }) {
  const agents = useApp().services?.agents;
  if (!agents) return null;
  return <Ask close={close} agents={agents} />;
}

function Ask({ close, agents }: { close: () => void; agents: AgentsApi }) {
  const app = useApp();
  // The page that was open when the box was: what "this" means in the message.
  const [docId] = useState(() => docIdOf(app.activeTab()?.path));
  const title = useQuerySelect(
    "doc.get",
    docId ? { id: docId } : null,
    (s) => s.data[0]?.document.title ?? null,
  );
  const [list, setList] = useState<AgentInfo[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [lastOptions, setLastOptions] = useDeviceSetting<Record<string, Record<string, string>>>(
    LAST_OPTIONS_KEY,
    {},
  );
  // Null until the person has typed: the box starts with the open page mentioned.
  const [typed, setTyped] = useState<string | null>(null);
  const [mentions, setMentions] = useState<ChatMention[]>([]);
  const [sending, setSending] = useState(false);
  const [started, setStarted] = useState<Started | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let current = true;
    agents
      .list()
      .then((next) => current && setList(next))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [agents]);

  const here: ChatMention | null = docId && title ? { id: docId, title } : null;
  const text = typed ?? (here ? `${mentionText(here)} ` : "");
  // The caret goes after the mention the box starts with.
  useEffect(() => {
    const node = field.current;
    if (!node) return;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }, [here?.id]);

  const agentId = picked ?? startingAgent(app, list);
  const chosen = lastOptions[agentId] ?? {};

  const send = () => {
    const message = text.trim();
    if (!message || sending) return;
    setSending(true);
    void startChat(agents, {
      started,
      onCreated: setStarted,
      agentId,
      options: chosen,
      text: message,
      mentions: mentionsIn(message, here ? [here, ...mentions] : mentions),
    })
      .then((chatId) => {
        // Read now: the box may have closed, and the dock changed, while this was on its way.
        const key = dockKey(app.workspace.workspaceId);
        app.storage.set(key, dock(app.storage.get<Docked[]>(key) ?? [], chatId));
        close();
      })
      .catch((error: unknown) => {
        setSending(false);
        app.notify({
          title: "Could not start the chat",
          description: error instanceof Error ? error.message : String(error),
          kind: "error",
        });
      });
  };

  return (
    // A light box near the top of the window; Escape or a click outside closes it.
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the backdrop only closes
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-gray-950/10 pt-[18vh]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div
        role="dialog"
        aria-label="Ask an agent"
        className="w-[560px] max-w-[calc(100vw-32px)] animate-in duration-150 fade-in zoom-in-95 motion-reduce:animate-none"
      >
        <Composer
          fieldRef={field}
          agents={list}
          agentId={agentId}
          onAgent={(id) => {
            setPicked(id);
            app.storage.set(LAST_AGENT_KEY, id);
          }}
          chosen={chosen}
          onOption={(optionId, value) =>
            setLastOptions({ ...lastOptions, [agentId]: { ...chosen, [optionId]: value } })
          }
          text={text}
          onText={setTyped}
          onSend={send}
          sending={sending}
          placeholder={here ? "Ask about this page…" : "Ask an agent about your notes…"}
          mentioning={{
            items: (query) => mentionItems(app, query),
            // The page the box started with counts as mentioned.
            value: here ? [here, ...mentions] : mentions,
            onChange: (next) => setMentions(next.filter((m) => m !== here)),
          }}
        />
      </div>
    </div>
  );
}

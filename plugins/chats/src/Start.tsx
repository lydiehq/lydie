// The home page's lead: a box to ask an agent. Nothing exists until something is said; the first
// message makes the chat, and the tab becomes it, the box gliding down to where a chat's box is.
import { useApp, useDeviceSetting } from "@lydie/plugin-api";
import type { TabInfo } from "@lydie/plugin-api";
import type { AgentInfo, AgentsApi, ChatMention } from "@lydie/plugin-api/hosted";
import { useEffect, useRef, useState } from "react";

import { boxGlideId, chatPath, LAST_AGENT_KEY, startingAgent } from "./chat.ts";
import { Composer } from "./Composer.tsx";
import { mentionItems, mentionsIn } from "./mentions.ts";
import { startChat } from "./start-chat.ts";
import type { Started } from "./start-chat.ts";

// Things to ask that work in any workspace, to start from: a click writes one into the box.
export const STARTERS = [
  "Tidy my inbox into the pages where things belong",
  "Plan my week from my notes",
  "Summarise what I wrote this week",
  "Find notes I started and never finished",
];

// What was last chosen per agent (its model), on this device: a new chat starts with it.
export const LAST_OPTIONS_KEY = "options";

export function ChatStart({ tab }: { tab: TabInfo }) {
  const agents = useApp().services?.agents;
  if (!agents) return null;
  return <Start tab={tab} agents={agents} />;
}

function Start({ tab, agents }: { tab: TabInfo; agents: AgentsApi }) {
  const app = useApp();
  const [list, setList] = useState<AgentInfo[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [lastOptions, setLastOptions] = useDeviceSetting<Record<string, Record<string, string>>>(
    LAST_OPTIONS_KEY,
    {},
  );
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [started, setStarted] = useState<Started | null>(null);
  const [mentions, setMentions] = useState<ChatMention[]>([]);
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

  useEffect(() => {
    if (tab.isFocused) field.current?.focus();
  }, [tab.isFocused]);

  const agentId = picked ?? startingAgent(app, list);
  const name = list.find((a) => a.id === agentId)?.name ?? "an agent";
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
      mentions: mentionsIn(message, mentions),
    })
      .then((chatId) => {
        // The tab becomes the chat, whose box is this one: it glides down to its place there.
        app.navigateTab(tab.id, chatPath(chatId));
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
    <div data-chat-start="" className="flex flex-col gap-3">
      <h1 className="text-center text-xl font-medium tracking-[-0.01rem] text-gray-950">
        What should {name} do in your notes?
      </h1>
      <Composer
        glideId={boxGlideId(tab.id)}
        place="home"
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
        onText={setText}
        onSend={send}
        sending={sending}
        placeholder="Find, write or tidy something… @ points at a page"
        mentioning={{
          items: (query) => mentionItems(app, query),
          value: mentions,
          onChange: setMentions,
        }}
      />
      {!text && (
        <ul aria-label="Things to ask" className="flex flex-wrap justify-center gap-1.5">
          {STARTERS.map((starter) => (
            <li key={starter}>
              <button
                type="button"
                className="rounded-full border border-gray-950/8 px-2.5 py-1 text-xs text-gray-600 outline-none hover:bg-gray-950/3 hover:text-gray-900 focus-visible:border-gray-950/30"
                onClick={() => {
                  setText(starter);
                  field.current?.focus();
                }}
              >
                {starter}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

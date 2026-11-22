// A chat's tab: what was said, what the agent is doing right now, and the box to write to it.
import {
  appName,
  docPath,
  HOME_PATH,
  PageLink,
  useApp,
  useDeviceSetting,
  useObservable,
  useQuerySelect,
  useTabState,
} from "@lydie/plugin-api";
import type { AppApi, ViewProps } from "@lydie/plugin-api";
import type {
  AgentInfo,
  AgentsApi,
  ChatMessage,
  ChatPage,
  ChatState,
} from "@lydie/plugin-api/hosted";
import {
  Button,
  CheckRegular,
  CloseRegular,
  Loading3Regular,
  RightRegular,
  Select,
  SelectItem,
  StatusBanner,
  StreamingMarkdown,
  WorkStatus,
} from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";

import { chatIdOf, LAST_AGENT_KEY, NEW_CHAT_TITLE, saveAsPage } from "./chat.ts";
import { followChat } from "./follow.ts";
import { PAGE_CHANGE_LABELS, toolLabel, workedLabel, workingLabel } from "./present.ts";
import { useSmoothText } from "./smooth.ts";

// Whether pages the agent writes and edits open beside the chat, on this device.
export const FOLLOW_KEY = "follow";

// The column a chat is read in, and the text set in it like a page's (without the page's own
// side padding: the column has it).
const COLUMN = "mx-auto w-full max-w-[720px] px-6";
const PROSE = "[--editor-block-padding-x:0px]";

export function ChatView({ tab }: ViewProps) {
  const agents = useApp().services?.agents;
  const chatId = chatIdOf(tab.path);
  if (!agents || !chatId) {
    return (
      <div className={`${COLUMN} pt-12 text-sm text-gray-500`}>
        Chats with agents run in the desktop app, in a workspace opened as a folder.
      </div>
    );
  }
  return <Chat key={chatId} chatId={chatId} tabId={tab.id} agents={agents} />;
}

export function ChatTabTitle({ path }: { path: string }) {
  const agents = useApp().services?.agents;
  const chats = useObservable(agents?.chats);
  const chatId = chatIdOf(path);
  const title = chats?.find((chat) => chat.id === chatId)?.title;
  return <span className="truncate">{title ?? "Chat"}</span>;
}

// The steps of a turn, behind one line: "Worked for 14 s · 5 steps".
function Work({ state }: { state: ChatState }) {
  return (
    <details className="group text-[0.8125rem] text-gray-500">
      <summary className="inline-flex min-h-7 cursor-pointer list-none items-center gap-1 rounded select-none hover:text-gray-900 [&::-webkit-details-marker]:hidden">
        {workedLabel(state)}
        <RightRegular className="size-3 transition-transform group-open:rotate-90" />
      </summary>
      <ul className="mt-1 mb-1 ml-1 flex flex-col gap-1 border-l-2 border-gray-950/8 pl-3">
        {state.tools.map((tool) => (
          <li key={tool.id} className="flex items-center gap-1.5">
            {tool.status === "completed" ? (
              <CheckRegular className="size-3.5 shrink-0" />
            ) : tool.status === "failed" ? (
              <CloseRegular className="size-3.5 shrink-0 text-red-600" />
            ) : (
              <Loading3Regular className="size-3.5 shrink-0 motion-safe:animate-spin" />
            )}
            <span className="truncate">{toolLabel(tool)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

// A page the turn changed, as a link to it.
function PageChip({ page }: { page: ChatPage }) {
  const title = useQuerySelect(
    "doc.get",
    { id: page.id },
    (s) => s.data[0]?.document.title ?? null,
  );
  const label = PAGE_CHANGE_LABELS[page.change];
  if (page.change === "trashed" || title === null) {
    return (
      <span className="rounded-md bg-gray-950/4 px-2 py-1 text-xs text-gray-500">
        {label} {title ? `“${title}”` : "a page"}
      </span>
    );
  }
  return (
    <PageLink
      path={docPath(page.id)}
      title={title}
      className="animate-in rounded-md bg-gray-950/4 px-2 py-1 text-xs text-gray-700 duration-300 fade-in slide-in-from-bottom-1 hover:bg-gray-950/8 motion-reduce:animate-none"
    >
      <span className="text-gray-500">{label}</span> {title}
    </PageLink>
  );
}

// How much of the message being written has been shown, by chat: when it becomes one of the
// chat's messages, that message carries on from there instead of starting over.
const shownOfReply = new Map<string, { text: string; shown: number }>();

// Text arriving: shown at an even pace, from `from` characters on.
function Arriving({ chatId, text, from }: { chatId: string | null; text: string; from: number }) {
  const shown = useSmoothText(text, from);
  useEffect(() => {
    if (chatId) shownOfReply.set(chatId, { text, shown: shown.length });
  }, [chatId, shown, text]);
  return <StreamingMarkdown className={PROSE}>{shown}</StreamingMarkdown>;
}

function Message({
  message,
  arrivesFrom,
}: {
  message: ChatMessage;
  // An agent's message that came in while the chat was open: how much of it was already shown
  // as it streamed (0: none, it is written out from the start). Null: it was there already.
  arrivesFrom: number | null;
}) {
  if (message.role === "user") {
    return (
      <div className="ml-auto max-w-[85%] animate-in rounded-2xl bg-gray-950/5 px-3.5 py-2 text-sm whitespace-pre-wrap text-gray-900 duration-200 fade-in slide-in-from-bottom-1 motion-reduce:animate-none">
        {message.text}
      </div>
    );
  }
  if (arrivesFrom !== null) {
    return <Arriving chatId={null} text={message.text} from={arrivesFrom} />;
  }
  return (
    <StreamingMarkdown streaming={false} className={PROSE}>
      {message.text}
    </StreamingMarkdown>
  );
}

// Reverts what the chat's agent changed, newest session first.
async function undoSessions(app: AppApi, sessionIds: readonly string[]) {
  let reverted = 0;
  let kept = 0;
  for (const sessionId of [...sessionIds].reverse()) {
    const result = await app.backend.execute(
      "history.undoSession",
      { sessionId },
      { scope: app.historyScope() },
    );
    reverted += result.undoneIds.length;
    kept += result.skipped.length;
  }
  return { reverted, kept };
}

function Chat({ chatId, tabId, agents }: { chatId: string; tabId: string; agents: AgentsApi }) {
  const app = useApp();
  const state = useObservable(agents.chat(chatId))!;
  const messages = useObservable(agents.messages(chatId))!;
  const summary = useObservable(agents.chats)!.find((chat) => chat.id === chatId) ?? null;
  const [list, setList] = useState<AgentInfo[]>([]);
  const [text, setText] = useTabState<string>("chat:draft", "");
  const [following, setFollowing] = useDeviceSetting<boolean>(FOLLOW_KEY, true);
  const [sending, setSending] = useState(false);
  // The agent to send the next message to, when it is not the chat's last one.
  const [picked, setPicked] = useState<string | null>(null);
  // "Undo its changes" was used; shown again once the agent has done more.
  const [undone, setUndone] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // Messages from before the chat was opened are shown at once; later ones arrive.
  const [openedAt] = useState(() => Date.now());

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

  useEffect(() => field.current?.focus(), []);

  // Pages the agent writes and edits open beside the chat, which keeps the focus.
  useEffect(() => {
    followChat(state, following, {
      openBeside: (path) => app.open(path, { mode: "split", focus: false }),
      docPath,
    });
  }, [app, following, state]);

  // Keeps the newest in view, unless the person scrolled up to read.
  const last = messages.at(-1);
  const pinned = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  });

  const agentId = picked ?? summary?.agentId ?? state.agentId ?? list[0]?.id ?? "";
  const name = list.find((a) => a.id === agentId)?.name ?? (agentId ? appName(agentId) : "Agent");
  const busy =
    state.status === "starting" || state.status === "working" || state.status === "waiting";
  const fail = (what: string) => (error: unknown) =>
    app.notify({
      title: what,
      description: error instanceof Error ? error.message : String(error),
      kind: "error",
    });

  const send = () => {
    const message = text.trim();
    if (!message || busy || sending || !agentId) return;
    setSending(true);
    pinned.current = true;
    void agents
      .send({ chatId, agentId, text: message })
      .then(() => {
        setText("");
        setUndone(false);
      }, fail("Could not send the message"))
      .then(() => setSending(false));
  };

  const pick = (id: string) => {
    setPicked(id);
    app.storage.set(LAST_AGENT_KEY, id);
  };

  const undo = async () => {
    const sure = await app.confirm({
      message: `Undo what ${name} changed?`,
      detail:
        "Everything it changed from this chat is put back. Changes that someone edited since are kept as they are.",
      confirmLabel: "Undo its changes",
    });
    if (!sure) return;
    undoSessions(app, state.sessionIds).then(({ reverted, kept }) => {
      setUndone(true);
      app.notify({
        title: reverted === 0 ? "There was nothing to undo" : `Undid ${reverted} changes`,
        ...(kept > 0 ? { description: `${kept} could not be undone and were kept.` } : {}),
      });
    }, fail("Could not undo the changes"));
  };

  const remove = async () => {
    const sure = await app.confirm({
      message: "Delete this chat?",
      detail:
        "What was said in it is deleted. The pages its agent wrote or changed stay as they are.",
      confirmLabel: "Delete chat",
      destructive: true,
    });
    if (!sure) return;
    agents
      .remove(chatId)
      .then(() => app.navigateTab(tabId, HOME_PATH), fail("Could not delete the chat"));
  };

  const error = state.status === "error" ? state.error : null;
  const keyName = list.find((a) => a.id === agentId)?.keyName ?? null;
  // The message being written is one of the chat's messages a moment before it stops being
  // "being written": it is shown once.
  const live = state.text && last?.text !== state.text.trim() ? state.text : "";
  // One line while it works and has nothing to say yet; the steps fold away once it writes.
  const status = busy && !live && !state.permission;
  const worked = state.tools.length > 0 && !status;
  const pages = busy ? [] : state.pages;
  const title = summary?.title ?? NEW_CHAT_TITLE;

  return (
    <div
      ref={scroller}
      data-scroll-root=""
      className="flex min-h-0 grow flex-col overflow-y-auto"
      onScroll={(event) => {
        const el = event.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
    >
      <div className={`${COLUMN} flex items-center gap-2 pt-8 pb-2`}>
        <input
          key={title}
          aria-label="Chat title"
          defaultValue={title}
          maxLength={200}
          className="min-w-0 grow truncate bg-transparent text-lg font-medium tracking-[-0.01rem] text-gray-950 outline-none placeholder:text-gray-300"
          onBlur={(event) => {
            const next = event.currentTarget.value.trim();
            if (next && next !== title) {
              agents.rename(chatId, next).catch(fail("Could not rename the chat"));
            } else {
              event.currentTarget.value = title;
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") field.current?.focus();
          }}
        />
        {messages.length > 0 && (
          <Button
            size="xs"
            variant="ghost"
            className="text-gray-500"
            onPress={() =>
              void saveAsPage(app, agents, chatId).catch(fail("Could not save the chat as a page"))
            }
          >
            Save as page
          </Button>
        )}
        <Button size="xs" variant="ghost" className="text-gray-500" onPress={() => void remove()}>
          Delete chat
        </Button>
      </div>

      <div className={`${COLUMN} flex grow flex-col gap-4 pt-4 pb-6`} aria-live="polite">
        {messages.length === 0 && !busy && (
          <p className="my-auto text-center text-sm text-gray-500">
            Ask {name} to find, write or tidy something in your notes.
          </p>
        )}
        {messages.map((message) => (
          <Message
            key={message.id}
            message={message}
            arrivesFrom={
              message.at <= openedAt
                ? null
                : shownOfReply.get(chatId)?.text.trim() === message.text
                  ? shownOfReply.get(chatId)!.shown
                  : 0
            }
          />
        ))}
        {worked && <Work state={state} />}
        {live && <Arriving chatId={chatId} text={live} from={0} />}
        {status && <WorkStatus label={workingLabel(state, name)} />}
        {state.permission && (
          <section
            aria-label="The agent asks"
            className="flex animate-in flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 duration-200 fade-in slide-in-from-bottom-1 motion-reduce:animate-none"
          >
            <p className="text-sm text-amber-900">
              {name} asks to: <span className="font-medium">{state.permission.title}</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {state.permission.options.map((option) => (
                <Button
                  key={option.id}
                  size="sm"
                  variant={option.kind === "allow_once" ? "primary" : "secondary"}
                  onPress={() =>
                    void agents.permit(chatId, state.permission!.id, option.id).catch(() => {})
                  }
                >
                  {option.name}
                </Button>
              ))}
            </div>
          </section>
        )}
        {pages.length > 0 && (
          <ul aria-label="Pages it changed" className="flex flex-wrap gap-1.5">
            {pages.map((page) => (
              <li key={page.id} className="flex">
                <PageChip page={page} />
              </li>
            ))}
          </ul>
        )}
        {error && (
          <StatusBanner
            kind="error"
            variant="card"
            action={
              error.kind === "auth" && keyName ? (
                <Button
                  size="xs"
                  variant="secondary"
                  onPress={() => app.overlays.open("settings", { page: "chats" })}
                >
                  Add an API key
                </Button>
              ) : undefined
            }
          >
            {error.message}
          </StatusBanner>
        )}
      </div>

      <div className={`sticky bottom-0 z-10 bg-surface ${COLUMN} pb-4`}>
        <form
          aria-label={`Message ${name}`}
          className="flex flex-col gap-1 rounded-xl border border-gray-950/10 bg-elevated p-2 shadow-sm transition-colors focus-within:border-gray-950/20"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <textarea
            ref={field}
            aria-label="Message"
            rows={1}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              // Enter sends; Shift+Enter makes a new line. Not while an input method composes.
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              send();
            }}
            placeholder={busy ? `${name} is working…` : `Ask ${name} about your notes…`}
            className="max-h-48 min-h-9 resize-none [field-sizing:content] px-1.5 py-1.5 text-sm text-gray-900 outline-none placeholder:text-gray-400"
          />
          <div className="flex items-center gap-1">
            <Select
              aria-label="Agent"
              variant="ghost"
              size="xs"
              selectedKey={agentId}
              isDisabled={busy}
              onSelectionChange={(key) => pick(String(key))}
            >
              {(list.some((a) => a.id === agentId) || !agentId
                ? list
                : [{ id: agentId, name }, ...list]
              ).map((agent) => (
                <SelectItem key={agent.id} id={agent.id}>
                  {agent.name}
                </SelectItem>
              ))}
            </Select>
            <Button
              size="xs"
              variant="ghost"
              aria-pressed={following}
              className={following ? "" : "text-gray-400"}
              onPress={() => setFollowing(!following)}
            >
              {following ? "Following" : "Not following"}
            </Button>
            <span className="grow" />
            {!busy && !undone && state.sessionIds.length > 0 && (
              <Button size="xs" variant="ghost" onPress={() => void undo()}>
                Undo its changes
              </Button>
            )}
            {busy ? (
              <Button
                size="sm"
                variant="secondary"
                onPress={() => void agents.cancel(chatId).catch(() => {})}
              >
                Stop
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                type="submit"
                isDisabled={!text.trim() || sending}
              >
                Send
              </Button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}

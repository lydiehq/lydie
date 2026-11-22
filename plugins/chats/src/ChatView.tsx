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
  ChatMention,
  ChatMessage,
  ChatPage,
  ChatState,
  ChatTool,
} from "@lydie/plugin-api/hosted";
import {
  Arrive,
  Button,
  CheckRegular,
  CloseRegular,
  GlideScroller,
  Loading3Regular,
  RightRegular,
  StatusBanner,
  StreamingMarkdown,
  Unfold,
  WorkStatus,
} from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";

import { offerSpot, RANK, releasePresence, setPresence } from "./caret.ts";
import { boxGlideId, chatIdOf, LAST_AGENT_KEY, NEW_CHAT_TITLE, saveAsPage } from "./chat.ts";
import { Composer } from "./Composer.tsx";
import { dock, dockKey } from "./dock.ts";
import type { Docked } from "./dock.ts";
import { followChat } from "./follow.ts";
import { mentionItems, mentionsIn } from "./mentions.ts";
import {
  PAGE_CHANGE_LABELS,
  runningTool,
  toolLabel,
  workedLabel,
  workingLabel,
} from "./present.ts";
import { useSmoothText } from "./smooth.ts";
import { LAST_OPTIONS_KEY } from "./Start.tsx";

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

// The title of the page a step names by id, once it is known here.
function useTitleOf(docId: string | null | undefined): string | null {
  return useQuerySelect(
    "doc.get",
    docId ? { id: docId } : null,
    (s) => s.data[0]?.document.title ?? null,
  );
}

// One step of a turn: how it went, and what it was.
function Step({ tool }: { tool: ChatTool }) {
  const title = useTitleOf(tool.docId);
  const running = tool.status === "pending" || tool.status === "in_progress";
  const failed = tool.status === "failed";
  return (
    <li className={`flex items-center gap-2 py-0.5 ${failed ? "text-red-600" : ""}`}>
      {running ? (
        <Loading3Regular className="size-3 shrink-0 motion-safe:animate-spin" />
      ) : failed ? (
        <CloseRegular className="size-3 shrink-0" />
      ) : (
        <CheckRegular className="size-3 shrink-0" />
      )}
      <span className={`min-w-0 flex-1 truncate ${running ? "lydie-shimmer" : ""}`}>
        {toolLabel(tool, title)}
      </span>
    </li>
  );
}

// The steps of a turn, behind one line: "Worked for 14 s · 5 steps". They stay with the chat,
// above what the turn came to.
function Work({ tools, turn }: Pick<ChatState, "tools" | "turn">) {
  const [open, setOpen] = useState(false);
  return (
    <div className="text-[0.8125rem] text-gray-500">
      <button
        type="button"
        aria-expanded={open}
        className="inline-flex min-h-7 cursor-pointer items-center gap-1 rounded py-0.5 outline-none select-none hover:text-gray-900 focus-visible:text-gray-900"
        onClick={() => setOpen(!open)}
      >
        {workedLabel({ tools, turn })}
        <RightRegular className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      <Unfold open={open}>
        <ul className="mt-1.5 mb-1 ml-1 flex max-h-80 flex-col gap-1 overflow-y-auto overscroll-contain border-l-2 border-gray-950/8 pl-3">
          {tools.map((tool) => (
            <Step key={tool.id} tool={tool} />
          ))}
        </ul>
      </Unfold>
    </div>
  );
}

// The one line while the agent works and has nothing to say yet.
function Working({ state, agent }: { state: ChatState; agent: string }) {
  const title = useTitleOf(runningTool(state)?.docId);
  return <WorkStatus label={workingLabel(state, agent, title)} />;
}

// A page the turn changed, as a link to it.
function PageChip({ page }: { page: ChatPage }) {
  const title = useQuerySelect(
    "doc.get",
    { id: page.id },
    (s) => s.data[0]?.document.title ?? null,
  );
  const label = page.rows
    ? `Added ${page.rows} ${page.rows === 1 ? "page" : "pages"} to`
    : PAGE_CHANGE_LABELS[page.change];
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

// A message said this long before the chat was opened still arrives: the one a chat starts
// with, sent from the home page a moment before the tab became the chat.
const FRESH_MS = 1500;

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
  fresh,
}: {
  message: ChatMessage;
  // An agent's message that came in while the chat was open: how much of it was already shown
  // as it streamed (0: none, it is written out from the start). Null: it was there already.
  arrivesFrom: number | null;
  // It was just said: it comes up into its place.
  fresh: boolean;
}) {
  if (message.role === "user") {
    return (
      <Arrive fresh={fresh} className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl bg-gray-950/5 px-3.5 py-2 text-sm whitespace-pre-wrap text-gray-900">
          {message.text}
        </div>
      </Arrive>
    );
  }
  const { work } = message;
  return (
    // What it had already shown of itself while it streamed is not shown arriving again.
    <Arrive fresh={fresh && !arrivesFrom} className="flex flex-col gap-1">
      {work && (
        <Work tools={work.tools} turn={{ startedAt: work.startedAt, endedAt: work.endedAt }} />
      )}
      {!message.text ? null : arrivesFrom !== null ? (
        <Arriving chatId={null} text={message.text} from={arrivesFrom} />
      ) : (
        <StreamingMarkdown streaming={false} className={PROSE}>
          {message.text}
        </StreamingMarkdown>
      )}
    </Arrive>
  );
}

// How full the agent's context is, and the plan it runs on, as it reports them.
function Meter({ usage, account }: { usage: ChatState["usage"]; account: string | null }) {
  if (!usage && !account) return null;
  const share = usage ? Math.min(1, usage.used / usage.size) : 0;
  const percent = Math.round(share * 100);
  return (
    <span
      className="flex shrink-0 items-center gap-1.5 px-2 text-xs text-gray-500"
      title={
        usage
          ? `${usage.used.toLocaleString()} of ${usage.size.toLocaleString()} tokens of context used`
          : undefined
      }
    >
      {account}
      {usage && (
        <>
          <span aria-hidden className="h-1 w-8 overflow-hidden rounded-full bg-gray-950/10">
            <span
              className={`block h-full rounded-full transition-[width] duration-500 ${
                share > 0.85 ? "bg-amber-500" : "bg-gray-500"
              }`}
              style={{ width: `${Math.max(4, percent)}%` }}
            />
          </span>
          <span aria-label={`${percent}% of its context used`}>{percent}%</span>
        </>
      )}
    </span>
  );
}

// Resolves the passages the chat's agent left in pencil in the pages this turn changed (they
// become ink). Returns how many.
async function keepPencil(app: AppApi, state: ChatState): Promise<number> {
  const sessions = new Set(state.sessionIds);
  const rows = (
    await Promise.all(
      state.pages
        .filter((page) => page.change !== "trashed")
        .map((page) => app.backend.query("thread.list", { documentId: page.id })),
    )
  ).flat();
  const open = rows.filter(
    (row) =>
      row.parentId === null &&
      row.kind === "edit" &&
      !row.resolvedAt &&
      row.sessionId !== null &&
      sessions.has(row.sessionId),
  );
  if (open.length === 0) return 0;
  await app.backend.transaction("Keep the agent's changes", async (ops) => {
    for (const row of open) await ops.thread.resolve({ id: row.id });
  });
  return open.length;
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

export function Chat({
  chatId,
  tabId = null,
  agents,
  compact = false,
}: {
  chatId: string;
  // The tab it fills; null for a chat docked in the window's corner.
  tabId?: string | null;
  agents: AgentsApi;
  compact?: boolean;
}) {
  const app = useApp();
  const state = useObservable(agents.chat(chatId))!;
  const messages = useObservable(agents.messages(chatId))!;
  const summary = useObservable(agents.chats)!.find((chat) => chat.id === chatId) ?? null;
  const [list, setList] = useState<AgentInfo[]>([]);
  // The draft is the tab's (it survives the tab being put away); a docked chat has no tab.
  const tabDraft = useTabState<string>("chat:draft", "");
  const ownDraft = useState("");
  const [text, setText] = compact ? ownDraft : tabDraft;
  const [following, setFollowing] = useDeviceSetting<boolean>(FOLLOW_KEY, true);
  const [docked, setDocked] = useDeviceSetting<Docked[]>(dockKey(app.workspace.workspaceId), []);
  const [lastOptions, setLastOptions] = useDeviceSetting<Record<string, Record<string, string>>>(
    LAST_OPTIONS_KEY,
    {},
  );
  const [sending, setSending] = useState(false);
  // The agent to send the next message to, when it is not the chat's last one.
  const [picked, setPicked] = useState<string | null>(null);
  // "Undo its changes" was used; shown again once the agent has done more.
  const [undone, setUndone] = useState(false);
  // The pages the message being written points at.
  const [mentions, setMentions] = useState<ChatMention[]>([]);
  const field = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const home = useRef<HTMLSpanElement>(null);
  // Messages from before the chat was opened are shown at once; later ones arrive.
  const [openedAt] = useState(() => Date.now());

  // An agent says what it offers (its models) once it has started: asked again then.
  const started = state.status === "working";
  useEffect(() => {
    let current = true;
    agents
      .list()
      .then((next) => current && setList(next))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [agents, started]);

  useEffect(() => field.current?.focus(), []);

  // Pages the agent writes and edits open where they can be watched, and the chat keeps the
  // focus: beside a chat's tab, or as a tab behind a docked chat.
  useEffect(() => {
    followChat(state, following, {
      openBeside: (path) =>
        app.open(path, compact ? { mode: "tab" } : { mode: "split", focus: false }),
      docPath,
    });
  }, [app, compact, following, state]);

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
  // The agent's caret: there while it works, and at home in the chat when it is nowhere else.
  const working = busy ? (state.agentId ?? agentId) : null;
  useEffect(() => {
    setPresence(chatId, working ? { agentId: working, name } : null);
  }, [chatId, working, name]);
  useEffect(() => {
    const leave = offerSpot(chatId, `home:${tabId ?? "dock"}`, () => {
      const el = home.current;
      if (!el || el.offsetParent === null) return null;
      const box = el.getBoundingClientRect();
      return { x: box.left, y: box.top, height: box.height, rank: RANK.home };
    });
    return () => {
      leave();
      releasePresence(chatId);
    };
  }, [chatId, tabId]);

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
      .send({ chatId, agentId, text: message, mentions: mentionsIn(message, mentions) })
      .then(() => {
        setText("");
        setMentions([]);
        setUndone(false);
      }, fail("Could not send the message"))
      .then(() => setSending(false));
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

  // What the agent wrote in pencil from this chat becomes ink: its passages are no longer
  // marked for review. (Dropping them instead is "Undo its changes".)
  const keep = () => {
    keepPencil(app, state).then(
      (kept) =>
        app.notify({
          title:
            kept === 0
              ? "Nothing was waiting in pencil"
              : `Kept ${kept} ${kept === 1 ? "passage" : "passages"}`,
        }),
      fail("Could not keep its changes"),
    );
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
    agents.remove(chatId).then(() => {
      if (tabId) app.navigateTab(tabId, HOME_PATH);
    }, fail("Could not delete the chat"));
  };

  // Out of the tab, into the window's corner: the tab goes back to the home page.
  const minimize = () => {
    setDocked(dock(docked, chatId));
    if (tabId) app.navigateTab(tabId, HOME_PATH);
  };

  const error = state.status === "error" ? state.error : null;
  const keyName = list.find((a) => a.id === agentId)?.keyName ?? null;
  // The message being written is one of the chat's messages a moment before it stops being
  // "being written": it is shown once.
  const live = state.text && last?.text !== state.text.trim() ? state.text : "";
  // One line while it works and has nothing to say yet; the steps fold away once it writes.
  const status = busy && !live && !state.permission;
  // The steps of a turn that is over are kept on its last message: shown there, not twice.
  const kept = messages.some((m) => m.work && m.work.startedAt === state.turn?.startedAt);
  const worked = state.tools.length > 0 && !status && !kept;
  const pages = busy ? [] : state.pages;
  const title = summary?.title ?? NEW_CHAT_TITLE;
  const canUndo = !busy && !undone && state.sessionIds.length > 0;
  const column = compact ? "w-full px-3" : COLUMN;

  return (
    <GlideScroller
      ref={scroller}
      data-scroll-root=""
      className="flex min-h-0 grow flex-col overflow-y-auto"
      onScroll={(event) => {
        const el = event.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
    >
      {!compact && (
        <div className={`${column} flex flex-col gap-0.5 pt-8 pb-2`}>
          <input
            key={title}
            aria-label="Chat title"
            defaultValue={title}
            maxLength={200}
            className="w-full truncate bg-transparent text-lg font-medium tracking-[-0.01rem] text-gray-950 outline-none placeholder:text-gray-300"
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
          {/* Under the title, so a long title and these never squeeze each other. */}
          <div className="-ml-2 flex flex-wrap items-center gap-x-1">
            <Meter
              usage={state.usage}
              account={list.find((a) => a.id === agentId)?.account ?? null}
            />
            <Button
              size="xs"
              variant="ghost"
              aria-pressed={following}
              className={following ? "text-gray-500" : "text-gray-400"}
              onPress={() => setFollowing(!following)}
            >
              {following ? "Following" : "Not following"}
            </Button>
            <Button size="xs" variant="ghost" className="text-gray-500" onPress={minimize}>
              Minimize
            </Button>
            {messages.length > 0 && (
              <Button
                size="xs"
                variant="ghost"
                className="text-gray-500"
                onPress={() =>
                  void saveAsPage(app, agents, chatId).catch(
                    fail("Could not save the chat as a page"),
                  )
                }
              >
                Save as page
              </Button>
            )}
            <Button
              size="xs"
              variant="ghost"
              className="text-gray-500"
              onPress={() => void remove()}
            >
              Delete chat
            </Button>
          </div>
        </div>
      )}

      <div
        className={`${column} flex grow flex-col ${compact ? "gap-3 pt-3 pb-3" : "gap-4 pt-4 pb-6"}`}
        aria-live="polite"
      >
        {messages.length === 0 && !busy && (
          <p className="my-auto text-center text-sm text-gray-500">
            Ask {name} to find, write or tidy something in your notes.
          </p>
        )}
        {messages.map((message) => (
          <Message
            key={message.id}
            message={message}
            fresh={message.at > openedAt - FRESH_MS}
            arrivesFrom={
              message.at <= openedAt
                ? null
                : shownOfReply.get(chatId)?.text.trim() === message.text
                  ? shownOfReply.get(chatId)!.shown
                  : 0
            }
          />
        ))}
        {worked && <Work tools={state.tools} turn={state.turn} />}
        <div className="relative flex flex-col">
          {/* Where the agent's caret is while its attention is on the chat. */}
          <span ref={home} aria-hidden className="absolute top-1 -left-3 h-5 w-0" />
          {live && <Arriving chatId={chatId} text={live} from={0} />}
          {status && <Working state={state} agent={name} />}
        </div>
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
        {(pages.length > 0 || canUndo) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {pages.length > 0 && (
              <ul aria-label="Pages it changed" className="flex flex-wrap gap-1.5">
                {pages.map((page) => (
                  <li key={page.id} className="flex">
                    <PageChip page={page} />
                  </li>
                ))}
              </ul>
            )}
            {canUndo && (
              <>
                <Button size="xs" variant="ghost" className="text-gray-500" onPress={keep}>
                  Keep its changes
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  className="text-gray-500"
                  onPress={() => void undo()}
                >
                  Undo its changes
                </Button>
              </>
            )}
          </div>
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

      <div
        className={`sticky bottom-0 z-10 ${compact ? "bg-elevated pb-3" : "bg-surface pb-4"} ${column}`}
      >
        <Composer
          {...(tabId ? { glideId: boxGlideId(tabId), place: "chat" } : {})}
          fieldRef={field}
          agents={
            list.some((a) => a.id === agentId) || !agentId ? list : [stub(agentId, name), ...list]
          }
          agentId={agentId}
          onAgent={(id) => {
            setPicked(id);
            app.storage.set(LAST_AGENT_KEY, id);
          }}
          chosen={summary?.options ?? {}}
          onOption={(optionId, value) => {
            setLastOptions({
              ...lastOptions,
              [agentId]: { ...lastOptions[agentId], [optionId]: value },
            });
            agents
              .setOption(chatId, optionId, value)
              .catch(fail("Could not change that for this chat"));
          }}
          text={text}
          onText={setText}
          onSend={send}
          busy={busy}
          onStop={() => void agents.cancel(chatId).catch(() => {})}
          sending={sending}
          placeholder={busy ? `${name} is working…` : `Ask ${name} about your notes…`}
          compact={compact}
          mentioning={{
            items: (query) => mentionItems(app, query),
            value: mentions,
            onChange: setMentions,
          }}
        />
      </div>
    </GlideScroller>
  );
}

// An agent a chat names that this device no longer lists: still shown in the box's menu.
const stub = (id: string, name: string): AgentInfo => ({
  id,
  name,
  keyName: null,
  hasKey: false,
  signIn: "",
  options: [],
  account: null,
});

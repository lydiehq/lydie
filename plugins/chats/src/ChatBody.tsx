// A chat's page: the conversation is the page's own body in the editor (the body slot's
// `fallback`), and under it what the agent is doing right now and the box to write to it. A page
// that is not a chat gets its editor back untouched, in the same place in the tree, so nothing
// remounts when the page's properties arrive.
import {
  appName,
  docPath,
  pageColumnClass,
  PageLink,
  useApp,
  useDeviceSetting,
  useObservable,
  useQuerySelect,
  useTabState,
} from "@lydie/plugin-api";
import type { AppApi, DocumentSlotProps } from "@lydie/plugin-api";
import type { AgentInfo, AgentsApi, ChatPage, ChatState } from "@lydie/plugin-api/hosted";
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

import { chatAgentOf, chatTitle, LAST_AGENT_KEY, NEW_CHAT_TITLE } from "./chat.ts";
import { chatOpened, followChat, noteReplyShown } from "./follow.ts";
import { PAGE_CHANGE_LABELS, toolLabel, workedLabel, workingLabel } from "./present.ts";
import { useSmoothText } from "./smooth.ts";

// Whether pages the agent writes and edits open beside the chat, on this device.
export const FOLLOW_KEY = "follow";

export function ChatBody({ docId, fallback }: DocumentSlotProps) {
  const agentId = useQuerySelect("doc.get", { id: docId, includeBody: true }, (s) =>
    chatAgentOf(s.data[0]?.document.properties),
  );
  return (
    <div
      className={agentId ? "flex min-h-0 grow flex-col [&_[data-doc-content]]:pb-4" : "contents"}
      data-chat={agentId ? "" : undefined}
    >
      {fallback}
      {agentId && <ChatDock docId={docId} agentId={agentId} />}
    </div>
  );
}

function ChatDock({ docId, agentId }: { docId: string; agentId: string }) {
  const agents = useApp().services?.agents;
  if (!agents) {
    return (
      <div className={`${pageColumnClass(false)} pb-6`}>
        <StatusBanner kind="info" variant="card">
          This page is a chat with {appName(agentId)}. To continue it, open this workspace as a
          folder in the Lydie desktop app.
        </StatusBanner>
      </div>
    );
  }
  return <Chat docId={docId} agentId={agentId} agents={agents} />;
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

// The message the agent is writing, at an even pace and set like the page it will be part of.
function Reply({ chatId, text }: { chatId: string; text: string }) {
  const shown = useSmoothText(text);
  // The page knows how much of it was seen here, for when it lands there.
  useEffect(() => noteReplyShown(chatId, shown.length, text.length), [chatId, shown, text]);
  return <StreamingMarkdown>{shown}</StreamingMarkdown>;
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

function Chat({ docId, agentId, agents }: { docId: string; agentId: string; agents: AgentsApi }) {
  const app = useApp();
  const state = useObservable(agents.chat(docId))!;
  const title = useQuerySelect(
    "doc.get",
    { id: docId, includeBody: true },
    (s) => s.data[0]?.document.title ?? null,
  );
  const empty = useQuerySelect(
    "doc.get",
    { id: docId, includeBody: true },
    (s) => s.data.length > 0 && !s.data[0]?.body?.markdown.trim(),
  );
  const [list, setList] = useState<AgentInfo[]>([]);
  const [text, setText] = useTabState<string>("chat:draft", "");
  const [following, setFollowing] = useDeviceSetting<boolean>(FOLLOW_KEY, true);
  const [sending, setSending] = useState(false);
  // "Undo its changes" was used; shown again once the agent has done more.
  const [undone, setUndone] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const dock = useRef<HTMLDivElement>(null);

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

  // The page's editor reveals what the agent adds to it while this box is under it.
  useEffect(() => chatOpened(docId), [docId]);

  // A new chat starts in the box, not in the page.
  useEffect(() => {
    if (empty) field.current?.focus();
  }, [empty]);

  // Pages the agent writes and edits open beside the chat, which keeps the focus.
  useEffect(() => {
    followChat(state, following, {
      openBeside: (path) => app.open(path, { mode: "split", focus: false }),
      docPath,
    });
  }, [app, following, state]);

  // Keeps the newest of the turn in view, unless the person scrolled up to read.
  useEffect(() => {
    const scroller = dock.current?.closest<HTMLElement>("[data-scroll-root]");
    if (!scroller) return;
    const fromEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (fromEnd < 240) scroller.scrollTop = scroller.scrollHeight;
  }, [state.text, state.tools.length, state.permission, state.status]);

  const name = list.find((a) => a.id === agentId)?.name ?? appName(agentId);
  const busy =
    state.status === "starting" || state.status === "working" || state.status === "waiting";
  const fail = (what: string) => (error: unknown) =>
    app.notify({
      title: what,
      description: error instanceof Error ? error.message : String(error),
      kind: "error",
    });

  const send = async () => {
    const message = text.trim();
    if (!message || busy || sending) return;
    setSending(true);
    try {
      if (title === NEW_CHAT_TITLE) {
        await app.backend.ops.doc.rename(
          { id: docId, title: chatTitle(message) },
          { history: false },
        );
      }
      await agents.send({ docId, agentId, text: message });
      setText("");
      setUndone(false);
    } catch (error) {
      fail("Could not send the message")(error);
    }
    setSending(false);
  };

  const pick = (id: string) => {
    if (id === agentId) return;
    app.storage.set(LAST_AGENT_KEY, id);
    app.backend.ops.doc
      .setProperties({ id: docId, set: { chat: id } }, { history: false })
      .catch(fail("Could not change the agent"));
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

  const error = state.status === "error" ? state.error : null;
  const keyName = list.find((a) => a.id === agentId)?.keyName ?? null;
  // One line while it works and has nothing to say yet; the steps fold away once it writes.
  const status = busy && !state.text && !state.permission;
  const worked = state.tools.length > 0 && !status;
  const pages = busy ? [] : state.pages;
  const column = pageColumnClass(false);

  return (
    <>
      <div className="flex flex-col gap-2 pb-4 empty:hidden" aria-live="polite">
        {worked && (
          <div className={column}>
            <Work state={state} />
          </div>
        )}
        {state.text && <Reply chatId={docId} text={state.text} />}
        {status && (
          <div className={column}>
            <WorkStatus label={workingLabel(state, name)} />
          </div>
        )}
        {state.permission && (
          <div className={column}>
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
                      void agents
                        .permit(state.docId, state.permission!.id, option.id)
                        .catch(() => {})
                    }
                  >
                    {option.name}
                  </Button>
                ))}
              </div>
            </section>
          </div>
        )}
        {pages.length > 0 && (
          <ul aria-label="Pages it changed" className={`${column} flex flex-wrap gap-1.5`}>
            {pages.map((page) => (
              <li key={page.id} className="flex">
                <PageChip page={page} />
              </li>
            ))}
          </ul>
        )}
        {error && (
          <div className={column}>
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
          </div>
        )}
      </div>
      <div ref={dock} className={`sticky bottom-0 z-10 bg-surface ${column} pb-4`}>
        <form
          aria-label={`Message ${name}`}
          className="flex flex-col gap-1 rounded-xl border border-gray-950/10 bg-elevated p-2 shadow-sm transition-colors focus-within:border-gray-950/20"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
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
              void send();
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
              {(list.some((a) => a.id === agentId) ? list : [{ id: agentId, name }, ...list]).map(
                (agent) => (
                  <SelectItem key={agent.id} id={agent.id}>
                    {agent.name}
                  </SelectItem>
                ),
              )}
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
                onPress={() => void agents.cancel(docId).catch(() => {})}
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
    </>
  );
}

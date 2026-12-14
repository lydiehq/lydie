import { describe, expect, it } from "bun:test";

import type { ChatState, ChatTool } from "@lydie/plugin-api/hosted";

import {
  adopt,
  editArmed,
  follow,
  followChat,
  newFollowed,
  requestReveal,
  REVEAL_WINDOW_MS,
  revealRequested,
  writingKey,
  writingOf,
  writingPath,
} from "./follow.ts";

const tool = (patch: Partial<ChatTool>): ChatTool => ({
  id: "t1",
  title: "lydie: create_doc",
  status: "pending",
  name: "create_doc",
  subject: null,
  docId: null,
  ...patch,
});

const chat = (patch: Partial<ChatState>): ChatState => ({
  chatId: "chat",
  agentId: "claude-code",
  status: "working",
  text: "",
  tools: [],
  pages: [],
  turn: { startedAt: 1, endedAt: null },
  permission: null,
  usage: null,
  error: null,
  sessionIds: [],
  ...patch,
});

function setup() {
  const opened: string[] = [];
  const actions = {
    openBeside: (path: string) => void opened.push(path),
    docPath: (id: string) => `/d/${id}`,
  };
  return { opened, actions, followed: newFollowed() };
}

describe("following an agent", () => {
  it("opens a tab for a page as soon as the agent names it, then hands the tab the page", () => {
    const { opened, actions, followed } = setup();
    const key = writingKey("chat", "t1");
    // The call appears before its input does.
    follow(chat({ tools: [tool({})] }), followed, actions);
    expect(opened).toEqual([]);

    const named = chat({ tools: [tool({ subject: "Trip to Lisbon" })] });
    follow(named, followed, actions);
    follow(named, followed, actions);
    expect(opened).toEqual([writingPath(key)]);
    expect(writingOf(key)).toEqual({ status: "pending", title: "Trip to Lisbon" });

    follow(chat({ ...named, pages: [{ id: "p1", change: "created" }] }), followed, actions);
    expect(writingOf(key)).toEqual({ status: "landed", title: "Trip to Lisbon", docId: "p1" });
    expect(revealRequested("p1")).toBe(true);
    // No second tab: the placeholder's becomes the page.
    expect(opened).toHaveLength(1);
  });

  it("opens a written page beside the chat when the agent did not name it first", () => {
    const { opened, actions, followed } = setup();
    follow(chat({ pages: [{ id: "p2", change: "created" }] }), followed, actions);
    expect(opened).toEqual(["/d/p2"]);
    expect(revealRequested("p2")).toBe(true);
  });

  it("opens the first few pages it edits, without a reveal", () => {
    const { opened, actions, followed } = setup();
    const pages = ["a", "b", "c", "d", "e"].map((id) => ({ id, change: "edited" as const }));
    follow(chat({ pages }), followed, actions);
    expect(opened).toEqual(["/d/a", "/d/b", "/d/c"]);
    expect(revealRequested("a")).toBe(false);
  });

  it("opens a page when an edit names it, tells its editor, and opens it once", () => {
    const { opened, actions, followed } = setup();
    const edit = tool({ id: "e1", name: "update_doc", docId: "p9" });
    follow(chat({ tools: [edit] }), followed, actions);
    expect(opened).toEqual(["/d/p9"]);
    expect(editArmed("p9")).toBe(true);
    // The change lands: the page is not opened a second time.
    const done = { ...edit, status: "completed" as const };
    follow(chat({ tools: [done], pages: [{ id: "p9", change: "edited" }] }), followed, actions);
    expect(opened).toEqual(["/d/p9"]);
    // The editor is still listening for a moment, then not.
    expect(editArmed("p9")).toBe(true);
    expect(editArmed("p9", Date.now() + 5000)).toBe(false);
  });

  it("gives each placeholder the page of its own call when calls finish out of order", () => {
    const { actions, followed } = setup();
    const a = tool({ id: "ta", subject: "A" });
    const b = tool({ id: "tb", subject: "B" });
    follow(chat({ chatId: "oo", tools: [a, b] }), followed, actions);
    const bDone = { ...b, status: "completed" as const };
    follow(
      chat({ chatId: "oo", tools: [a, bDone], pages: [{ id: "page-b", change: "created" }] }),
      followed,
      actions,
    );
    expect(writingOf(writingKey("oo", "tb"))).toMatchObject({ docId: "page-b" });
    expect(writingOf(writingKey("oo", "ta"))?.status).toBe("pending");
    const aDone = { ...a, status: "completed" as const };
    follow(
      chat({
        chatId: "oo",
        tools: [aDone, bDone],
        pages: [
          { id: "page-b", change: "created" },
          { id: "page-a", change: "created" },
        ],
      }),
      followed,
      actions,
    );
    expect(writingOf(writingKey("oo", "ta"))).toMatchObject({ docId: "page-a" });
  });

  it("stops waiting for an edit whose turn ended without a report", () => {
    const { actions, followed } = setup();
    const edit = tool({ id: "e2", name: "update_doc", docId: "p10" });
    follow(chat({ tools: [edit] }), followed, actions);
    expect(editArmed("p10")).toBe(true);
    follow(chat({ turn: { startedAt: 3, endedAt: null } }), followed, actions);
    expect(editArmed("p10", Date.now() + 5000)).toBe(false);
  });

  it("marks a page that never came", () => {
    const { actions, followed } = setup();
    const key = writingKey("chat", "t7");
    const named = chat({ tools: [tool({ id: "t7", subject: "Budget" })] });
    follow(named, followed, actions);
    follow(chat({ ...named, status: "idle" }), followed, actions);
    expect(writingOf(key)?.status).toBe("failed");
  });

  it("starts over with the next turn, and replays nothing it adopted", () => {
    const { opened, actions, followed } = setup();
    const before = chat({
      tools: [tool({ id: "t9", subject: "Old" })],
      pages: [{ id: "old", change: "created" }],
    });
    adopt(before, followed);
    follow(before, followed, actions);
    expect(opened).toEqual([]);

    const next = chat({
      turn: { startedAt: 2, endedAt: null },
      pages: [{ id: "new", change: "created" }],
    });
    follow(next, followed, actions);
    expect(opened).toEqual(["/d/new"]);
  });
});

describe("followChat", () => {
  it("remembers what a chat acted on across remounts of its page", () => {
    const { opened, actions } = setup();
    const named = chat({ chatId: "c2", tools: [tool({ subject: "Plan" })] });
    // First sight of the chat: taken as seen.
    followChat(chat({ chatId: "c2" }), true, actions);
    followChat(named, true, actions);
    // The pane opening beside remounts the chat, which reports the same state again.
    followChat(named, true, actions);
    followChat({ ...named, pages: [{ id: "p9", change: "created" }] }, true, actions);
    expect(opened).toEqual([writingPath(writingKey("c2", "t1"))]);
    expect(writingOf(writingKey("c2", "t1"))).toMatchObject({ status: "landed", docId: "p9" });
  });

  it("opens nothing while following is off, nor afterwards for what happened then", () => {
    const { opened, actions } = setup();
    followChat(chat({ chatId: "c3" }), false, actions);
    const wrote = chat({ chatId: "c3", pages: [{ id: "q1", change: "created" }] });
    followChat(wrote, false, actions);
    followChat(wrote, true, actions);
    expect(opened).toEqual([]);
  });
});

describe("reveal requests", () => {
  it("last a few seconds", () => {
    requestReveal("r1", 1000);
    expect(revealRequested("r1", 1000 + REVEAL_WINDOW_MS)).toBe(true);
    expect(revealRequested("r1", 1001 + REVEAL_WINDOW_MS)).toBe(false);
    expect(revealRequested("never")).toBe(false);
  });
});

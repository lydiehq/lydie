import { expect, test } from "bun:test";

import { commentsScreen } from "./screen.ts";
import type { CommentsPorts, CommentsView } from "./screen.ts";

function sheets() {
  let kept: CommentsView = { draft: null, current: null, unplaced: [] };
  const answers: { resolve(value: unknown): void; reject(error: Error): void }[] = [];
  const rows = (name: string) =>
    name === "page"
      ? [{ document: { id: "p1", deletedAt: null } }]
      : name === "access"
        ? [{ level: "edit" }]
        : [];
  const ports = {
    hosted: true,
    now: () => Date.parse("2026-12-28T12:00:00Z"),
    context: { getSnapshot: () => ({ me: "u1", names: new Map() }), subscribe: () => () => {} },
    reads: {
      live: (name: string) => ({
        state: { data: rows(name), isLoading: false, error: undefined },
        subscribe: () => () => {},
        close() {},
      }),
    },
    writer: {
      execute: () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
    },
    view: {
      getSnapshot: () => kept,
      subscribe: () => () => {},
      set: (next: Partial<CommentsView>) => void (kept = { ...kept, ...next }),
    },
  } as unknown as CommentsPorts;
  const open = () => {
    const screen = commentsScreen({ page: "p1" }, ports);
    const leave = screen.subscribe(() => {});
    return { screen, close: () => (leave(), screen.close()) };
  };
  return { open, answers, view: () => kept, set: ports.view.set };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const draft = { quote: "Ferry", prefix: "", suffix: "" };

test("what was typed is there again, with its passage, after the sheet was closed", () => {
  const { open, set } = sheets();
  set({ draft });
  const first = open();
  first.screen.dispatch({ type: "typeComment", thread: null, text: "When does it leave?" });
  first.close();
  const again = open();
  expect(again.screen.state.compose?.text).toBe("When does it leave?");
  expect(again.screen.state.passage).toBe("Ferry");
});

test("a sheet in which nothing was typed leaves what another kept", () => {
  const { open } = sheets();
  const [first, other] = [open(), open()];
  first.screen.dispatch({ type: "typeComment", thread: null, text: "Half a comment" });
  first.close();
  other.close();
  expect(open().screen.state.compose?.text).toBe("Half a comment");
});

test("nothing is kept of an empty field, nor of what was sent", async () => {
  const { open, set, view, answers } = sheets();
  set({ draft });
  const empty = open();
  empty.screen.dispatch({ type: "typeComment", thread: null, text: "  " });
  empty.close();
  expect(view()).toMatchObject({ draft: null, typed: {} });

  const sent = open();
  sent.screen.dispatch({ type: "typeComment", thread: null, text: "Sent" });
  sent.screen.dispatch({ type: "sendComment", thread: null });
  sent.close();
  answers[0]!.resolve({ id: "t1" });
  await settled();
  expect(view().typed).toEqual({});
});

test("a comment that could not be saved after the sheet was closed is not lost", async () => {
  const { open, answers } = sheets();
  const { screen, close } = open();
  screen.onEffect(() => {});
  screen.dispatch({ type: "typeComment", thread: null, text: "Kept" });
  screen.dispatch({ type: "sendComment", thread: null });
  close();
  answers[0]!.reject(new Error("The disk is full"));
  await settled();
  expect(open().screen.state.compose?.text).toBe("Kept");
});

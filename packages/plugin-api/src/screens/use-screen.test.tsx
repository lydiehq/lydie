import { afterEach, expect, test } from "bun:test";

import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";

import type { Backend } from "../backend.ts";
import type { ConfirmOptions, ToastOptions } from "../plugin.ts";
import { BackendProvider, HostProvider, TabProvider } from "../react.tsx";
import type { HostBridge } from "../react.tsx";
import { askFirst, createScreen, showToast, unhandled, useScreen } from "./index.ts";
import type { ScreenDef, ScreenTools, TrashEffect } from "./index.ts";

afterEach(cleanup);

type State = { of: string; count: number; row: { name: string } };
type Action =
  | { type: "add" }
  | { type: "ask" }
  | { type: "answer"; ask: string; yes: boolean }
  | { type: "write" }
  | { type: "go" };

function setup({ strict = false } = {}) {
  const log: string[] = [];
  const toasts: ToastOptions[] = [];
  const questions: { options: ConfirmOptions; answer: (yes: boolean) => void }[] = [];
  const executed: unknown[][] = [];
  const queried: unknown[][] = [];
  const passed: string[] = [];
  const app = {
    historyScope: () => "active-tab",
    notify: (options: ToastOptions) => void toasts.push(options),
    confirm: (options: ConfirmOptions) =>
      new Promise<boolean>((answer) => questions.push({ options, answer })),
  };
  const backend = {
    info: { mode: "synced", workspaceId: "w1", persistent: true },
    execute: async (...args: unknown[]) => void executed.push(args),
    query: async (...args: unknown[]) => {
      queried.push(args);
      return args[0] === "doc.accessOf"
        ? [
            { documentId: "d2", level: "view" },
            { documentId: "d1", level: "full" },
          ]
        : [args];
    },
  } as unknown as Backend;
  const seen: ScreenTools[] = [];
  const toast = { type: "toast", undo: null, durationMs: null, key: null } as const;
  const def: ScreenDef<string, State, Action, TrashEffect> = {
    open(of, tools) {
      seen.push(tools);
      return createScreen<State, Action, TrashEffect>(({ send, changed }) => {
        let count = 0;
        return {
          state: () => ({ of, count, row: { name: "same" } }),
          dispatch(action) {
            if (action.type === "add") count++;
            if (action.type === "ask")
              send({
                type: "confirm",
                ask: "1",
                message: "Sure?",
                detail: null,
                confirm: "Yes",
                destructive: true,
              });
            if (action.type === "answer") {
              log.push(`answered ${action.yes}`);
              send({ ...toast, style: "error", message: "It failed", detail: "Why" });
            }
            if (action.type === "go") send({ type: "openPage", page: "d1" });
            if (action.type === "write") void tools.writer.execute("doc.purge", { id: "d1" });
            changed();
          },
          connect() {
            log.push(`connect ${of}`);
            return () => void log.push(`leave ${of}`);
          },
          close: () => void log.push(`close ${of}`),
        };
      });
    },
    perform(effect, { app, dispatch, pass }) {
      switch (effect.type) {
        case "openPage":
          return pass(effect);
        case "confirm":
          return askFirst(app, effect, dispatch);
        case "toast":
          return showToast(app, effect);
        default:
          return unhandled(effect);
      }
    },
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <HostProvider host={{ app } as unknown as HostBridge}>
      <BackendProvider backend={backend}>
        <TabProvider tab={{ id: "t1" } as never}>{children}</TabProvider>
      </BackendProvider>
    </HostProvider>
  );
  const onPassed = (effect: TrashEffect) =>
    void passed.push(effect.type === "openPage" ? `${effect.type} ${effect.page}` : effect.type);
  const render = (open: string) =>
    renderHook((of: string) => useScreen(def, of, onPassed), {
      wrapper,
      initialProps: open,
      reactStrictMode: strict,
    });
  return { render, log, toasts, questions, executed, queried, passed, seen };
}

test("State follows what is dispatched, and what did not change is the same object", () => {
  const { render, log } = setup();
  const { result, unmount } = render("a");
  const [before, dispatch] = result.current;
  expect(before).toEqual({ of: "a", count: 0, row: { name: "same" } });
  act(() => dispatch({ type: "add" }));
  expect(result.current[0].count).toBe(1);
  expect(result.current[0].row).toBe(before.row);
  expect(result.current[1]).toBe(dispatch);
  unmount();
  expect(log).toEqual(["connect a", "leave a", "close a"]);
});

test("opened with something else, it is another screen", () => {
  const { render, log } = setup();
  const { result, rerender } = render("a");
  act(() => result.current[1]({ type: "add" }));
  rerender("b");
  expect(result.current[0]).toMatchObject({ of: "b", count: 0 });
  expect(log.toSorted()).toEqual(["close a", "connect a", "connect b", "leave a"]);
});

test("in StrictMode the screen that is left is closed and another follows", () => {
  const { render, log } = setup({ strict: true });
  const { result, unmount } = render("a");
  act(() => result.current[1]({ type: "add" }));
  expect(result.current[0].count).toBe(1);
  unmount();
  const count = (what: string) => log.filter((line) => line === what).length;
  expect(count("connect a")).toBe(2);
  expect(count("close a")).toBe(2);
});

test("a question is the app's dialog; its answer and what comes of it arrive after the component is gone", async () => {
  const { render, log, toasts, questions } = setup();
  const { result, unmount } = render("a");
  act(() => result.current[1]({ type: "ask" }));
  expect(questions.map(({ options }) => options)).toEqual([
    { message: "Sure?", confirmLabel: "Yes", destructive: true },
  ]);
  unmount();
  questions[0]!.answer(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(log.at(-1)).toBe("answered true");
  expect(toasts).toEqual([{ kind: "error", title: "It failed", description: "Why" }]);
});

test("what a screen writes goes on its tab's undo stack, and what it reads is asked of the backend", async () => {
  const { render, executed, seen } = setup();
  const { result } = render("a");
  act(() => result.current[1]({ type: "write" }));
  expect(executed).toEqual([["doc.purge", { id: "d1" }, { scope: "t1" }]]);
  const { reads, hosted } = seen[0]!;
  expect(hosted).toBe(true);
  expect(await reads.once("memberships", { of: "u1" })).toEqual([
    ["teamspace.memberships", { workspaceId: "w1", userId: "u1" }],
  ] as never);
});

test("who may do what with each page of a list is one question", async () => {
  const { render, seen, queried } = setup();
  render("a");
  const { reads } = seen[0]!;
  const found = await Promise.all(["d1", "d2", "gone"].map((id) => reads.once("access", { id })));
  expect(queried).toEqual([["doc.accessOf", { ids: ["d1", "d2", "gone"] }]]);
  expect(found.map((rows) => rows[0]?.level)).toEqual(["full", "view", undefined]);
});

test("what is only the component's is passed on to it, until it is gone", () => {
  const { render, passed } = setup();
  const { result, unmount } = render("a");
  const [, dispatch] = result.current;
  act(() => dispatch({ type: "go" }));
  expect(passed).toEqual(["openPage d1"]);
  unmount();
  dispatch({ type: "go" });
  expect(passed).toHaveLength(1);
});

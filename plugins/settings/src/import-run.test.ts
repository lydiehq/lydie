import { expect, test } from "bun:test";

import type { AppApi, ToastOptions } from "@lydie/plugin-api";
import type { ImportPlan } from "@lydie/plugin-api/import";

import { createImportRuns } from "./import-run.ts";

const plan: ImportPlan = {
  rootTitle: "Notion",
  pages: [{ id: "p1", parentId: null, title: "Home", markdown: "" }],
  files: [],
  warnings: [],
};

// A workspace whose first page waits until it is let through.
function setup() {
  const notices: ToastOptions[] = [];
  const first = Promise.withResolvers<void>();
  const ops = { doc: { create: () => first.promise } };
  const app = {
    workspace: { workspaceId: "ws", mode: "local" },
    backend: {
      query: async () => [],
      ops,
      transaction: (_: string, body: (o: unknown) => Promise<unknown>) => body(ops),
    },
    notify: (notice: ToastOptions) => notices.push(notice),
    openDoc: () => {},
  } as unknown as AppApi;
  return { app, notices, first, runs: createImportRuns() };
}

test("an import goes on after its dialog closed, says when it ended, and is there to read", async () => {
  const { app, notices, first, runs } = setup();
  const close = runs.subscribe(() => {});
  const ended = runs.start(app, "Notion", plan);
  close();
  expect(runs.get().kind).toBe("running");
  first.resolve();
  await ended;
  expect(runs.get()).toMatchObject({ kind: "done", from: "Notion", result: { pages: 1 } });
  expect(notices.map((n) => n.title)).toEqual(["Imported 1 page from Notion"]);
});

test("a second import does not start while one is running", async () => {
  const { app, first, runs } = setup();
  const ended = runs.start(app, "Notion", plan);
  await runs.start(app, "Evernote", plan);
  expect(runs.get()).toMatchObject({ kind: "running", from: "Notion" });
  first.resolve();
  await ended;
});

test("an import that fails with its dialog closed says so, and can be tried again", async () => {
  const { app, notices, first, runs } = setup();
  const ended = runs.start(app, "Notion", plan);
  first.reject(new Error("The disk is full"));
  await ended;
  expect(runs.get()).toMatchObject({ kind: "failed", plan });
  expect(notices.map((n) => n.title)).toEqual(["The import from Notion stopped"]);
});

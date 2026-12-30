import { describe, expect, test } from "bun:test";

import type { AppApi } from "@lydie/plugin-api";

import { draftContent, INBOX_KEY, keepDraft, send, splitPage } from "./capture.ts";

// The parts of the app `send` uses; the formatting itself is the runtime's.
function fakeApp(inboxName: string | null = null) {
  const calls: Array<{ op: string; input: unknown; options: unknown }> = [];
  const record = (op: string, result: unknown) => async (input: unknown, options: unknown) => {
    calls.push({ op, input, options });
    return result;
  };
  const app = {
    workspace: { workspaceId: "w1" },
    storage: { get: (key: string) => (key === INBOX_KEY ? inboxName : null) },
    historyScope: () => "scope-1",
    backend: {
      ops: {
        inbox: {
          capture: record("inbox.capture", {
            inboxId: "inbox-1",
            documentId: "inbox-1",
            created: false,
          }),
        },
        doc: {
          create: record("doc.create", { id: "new-1" }),
          updateBody: record("doc.updateBody", {}),
        },
      },
    },
  } as unknown as AppApi;
  return { app, calls };
}

const options = { scope: "scope-1", label: "Quick capture" };

describe("quick capture", () => {
  test("adds to the inbox with the local time, as one undoable step", async () => {
    const { app, calls } = fakeApp();
    expect(await send(app, { mode: "inbox" }, "Call Sam", new Date(2026, 10, 13, 9, 7))).toBe(
      "inbox-1",
    );
    expect(calls).toEqual([
      {
        op: "inbox.capture",
        input: { workspaceId: "w1", markdown: "Call Sam", time: "09:07", inbox: "Inbox" },
        options,
      },
    ]);
  });

  test("uses this device's inbox name, and skips an empty capture", async () => {
    const { app, calls } = fakeApp("Notes to sort");
    expect(await send(app, { mode: "inbox" }, "  ")).toBeNull();
    await send(app, { mode: "inbox" }, "x");
    expect(calls.map((c) => (c.input as { inbox: string }).inbox)).toEqual(["Notes to sort"]);
  });

  test("a new page takes its title from the first line and the rest as its body", async () => {
    const { app, calls } = fakeApp();
    expect(
      await send(app, { mode: "page", parentId: "p1" }, "Trip to Oslo\n\n- book the train\n"),
    ).toBe("new-1");
    expect(calls).toEqual([
      {
        op: "doc.create",
        input: {
          workspaceId: "w1",
          parentId: "p1",
          title: "Trip to Oslo",
          markdown: "- book the train",
        },
        options,
      },
    ]);
  });

  test("adding to a page appends to its body and leaves the rest alone", async () => {
    const { app, calls } = fakeApp();
    expect(await send(app, { mode: "append", docId: "d1" }, "One more thing\n")).toBe("d1");
    expect(calls).toEqual([
      {
        op: "doc.updateBody",
        input: { id: "d1", edits: [{ type: "append", newStr: "One more thing" }] },
        options,
      },
    ]);
  });
});

describe("splitPage", () => {
  test.each([
    ["Groceries", { title: "Groceries", markdown: null }],
    ["\n\n## Plan\nfirst\n\nsecond", { title: "Plan", markdown: "first\n\nsecond" }],
    ["#standup notes\n# Agenda", { title: "#standup notes", markdown: "# Agenda" }],
  ])("%j", (text, expected) => {
    expect(splitPage(text)).toEqual(expected);
  });
});

describe("the draft", () => {
  test("is kept for a while after the box closes, and cleared by an empty one", () => {
    keepDraft("half a thought", 1_000);
    expect(draftContent<string>(1_000 + 4 * 60_000)).toBe("half a thought");
    expect(draftContent(1_000 + 6 * 60_000)).toBeNull();
    keepDraft(null, 2_000);
    expect(draftContent(2_000)).toBeNull();
  });
});

import { describe, expect, test } from "bun:test";

import { selectionActions, selectionMenuItems } from "./document-menu.ts";
import type { DocumentSelectionAction } from "./document-menu.ts";
import type { AppApi, Contributed, DocumentRef, DocumentSelection } from "./plugin.ts";

const ref = (id: string, parentId: string | null = null): DocumentRef => ({
  id,
  title: id.toUpperCase(),
  parentId,
});
const a = ref("a");
const a1 = ref("a1", "a");
const b = ref("b");

function fakeApp({ answer = true, content = true } = {}) {
  const opened: { id: string; mode: unknown }[] = [];
  const transactions: { label: string; scope: unknown; ids: string[] }[] = [];
  const confirms: string[] = [];
  const app = {
    openDoc: (id: string, options?: { mode?: unknown }) =>
      void opened.push({ id, mode: options?.mode }),
    historyScope: () => "active-tab",
    formatKeybinding: () => "⌘Z",
    notify() {},
    confirm: async ({ message }: { message: string }) => {
      confirms.push(message);
      return answer;
    },
    backend: {
      query: async (name: string, { id }: { id: string }) =>
        name === "doc.get"
          ? [
              {
                document: { id, title: id, workspaceId: "ws" },
                body: { markdown: content ? "Text" : "" },
              },
            ]
          : [],
      transaction: async (
        label: string,
        fn: (tx: { doc: { delete(input: { id: string }): Promise<void> } }) => Promise<void>,
        options: { scope?: string },
      ) => {
        const ids: string[] = [];
        transactions.push({ label, scope: options.scope, ids });
        await fn({ doc: { delete: async ({ id }) => void ids.push(id) } });
      },
    },
  } as unknown as AppApi;
  return { app, opened, transactions, confirms };
}

function selectionOf(scope?: string) {
  let cleared = 0;
  const selection: DocumentSelection = {
    docs: [a, a1, b],
    top: [a, b],
    ...(scope ? { scope } : {}),
    clear() {
      cleared++;
    },
  };
  return { selection, cleared: () => cleared };
}

const contribution = (
  def: Partial<Contributed<"documentMenu">> & { id: string },
): Contributed<"documentMenu"> => ({ pluginId: "p", label: def.id, run() {}, ...def });

const byId = (actions: DocumentSelectionAction[], id: string) => {
  const action = actions.find((x) => x.id === id);
  if (!action) throw new Error(`no action ${id}`);
  return action;
};

describe("selectionActions", () => {
  test("open, then what plugins offer for several in their order, then delete", () => {
    const { app } = fakeApp();
    const { selection } = selectionOf();
    const ran: string[][] = [];
    const actions = selectionActions(
      selection,
      [
        contribution({
          id: "late",
          order: 9,
          danger: true,
          many: { label: (docs) => `Late ${docs.length}`, run() {} },
        }),
        contribution({ id: "single-only" }),
        contribution({
          id: "early",
          order: 1,
          many: {
            label: (docs) => `Early ${docs.length}`,
            run: (docs) => void ran.push(docs.map((d) => d.id)),
          },
        }),
      ],
      app,
    );
    expect(actions.map((x) => [x.id, x.label, x.paletteTitle, x.danger])).toEqual([
      ["open-tab", "Open 3 in new tabs", "Open 3 documents in new tabs", undefined],
      ["plugin:p:early", "Early 3", undefined, undefined],
      ["plugin:p:late", "Late 3", undefined, true],
      ["delete", "Move 3 documents to trash", "Delete 3 documents", true],
    ]);

    void byId(actions, "plugin:p:early").run();
    expect(ran).toEqual([["a", "a1", "b"]]);
  });

  test("an item is offered only when it applies to every selected document", () => {
    const { app } = fakeApp();
    const many = { label: () => "Several", run() {} };
    const ids = selectionActions(
      selectionOf().selection,
      [
        contribution({ id: "all", when: () => true, many }),
        contribution({ id: "not-b", when: (doc) => doc.id !== "b", many }),
      ],
      app,
    ).map((x) => x.id);
    expect(ids).toEqual(["open-tab", "plugin:p:all", "delete"]);
  });

  test("open brings the first to the front and opens the rest behind it", () => {
    const { app, opened } = fakeApp();
    void byId(selectionActions(selectionOf().selection, [], app), "open-tab").run();
    expect(opened).toEqual([
      { id: "a", mode: "tab" },
      { id: "a1", mode: "background" },
      { id: "b", mode: "background" },
    ]);
  });

  test("delete trashes the topmost, counts them all, and clears the selection", async () => {
    const { app, transactions, confirms } = fakeApp();
    const { selection, cleared } = selectionOf("list-tab");
    await byId(selectionActions(selection, [], app), "delete").run();
    expect(confirms).toEqual(["Move 3 documents to the trash?"]);
    expect(transactions).toEqual([
      { label: "Move 3 documents to trash", scope: "list-tab", ids: ["a", "b"] },
    ]);
    expect(cleared()).toBe(1);
  });

  test("delete without the list's scope takes the active tab's", async () => {
    const { app, transactions } = fakeApp({ content: false });
    await byId(selectionActions(selectionOf().selection, [], app), "delete").run();
    expect(transactions[0]?.scope).toBe("active-tab");
  });

  test("a refused delete keeps the selection", async () => {
    const { app, transactions } = fakeApp({ answer: false });
    const { selection, cleared } = selectionOf();
    await byId(selectionActions(selection, [], app), "delete").run();
    expect(transactions).toEqual([]);
    expect(cleared()).toBe(0);
  });
});

describe("selectionMenuItems", () => {
  const action = (id: string, danger?: boolean): DocumentSelectionAction => ({
    id,
    label: id,
    ...(danger ? { danger } : {}),
    run() {},
  });
  const shape = (actions: DocumentSelectionAction[]) =>
    selectionMenuItems(actions).map((item) =>
      "type" in item && item.type === "separator" ? "---" : item.id,
    );

  test("the destructive ones go last, under a separator", () => {
    expect(shape([action("open"), action("del", true), action("fav")])).toEqual([
      "open",
      "fav",
      "---",
      "del",
    ]);
  });

  test("no separator without both kinds", () => {
    expect(shape([action("open"), action("fav")])).toEqual(["open", "fav"]);
    expect(shape([action("del", true)])).toEqual(["del"]);
  });

  test("items carry the label, icon and danger", () => {
    const icon = "★";
    expect(selectionMenuItems([{ ...action("del", true), label: "Delete", icon }])).toEqual([
      { id: "del", label: "Delete", icon, danger: true },
    ]);
  });
});

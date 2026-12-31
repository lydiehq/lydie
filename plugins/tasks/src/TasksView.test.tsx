import { afterEach, beforeEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge, LiveState, TabInfo } from "@lydie/plugin-api";
import { ownedId, TASKS_OWNER, todayIso } from "@lydie/plugin-api/databases";
import type { DatabaseDefinition, DatabaseSummaryRow } from "@lydie/plugin-api/databases";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { tasksCollection } from "./tasks.ts";
import { TasksView } from "./TasksView.tsx";

const WS = "01973200-0000-0000-0000-000000000000";
const T = "2026-11-13T10:00:00.000Z";
const TASKS = ownedId(WS, "local", TASKS_OWNER, "database");

const property = (id: string, name: string, type: string, config: object = {}) => ({
  id,
  name,
  type,
  key: name,
  config,
  databaseId: TASKS,
});

const option = (name: string, group: string) => ({ id: name, name, color: "default", group });

// Renamed throughout: the page may rely on roles and option groups only.
const definition = {
  database: {
    id: TASKS,
    config: {
      owner: {
        ...TASKS_OWNER,
        hidden: true,
        roles: { status: "p1", due: "p2", priority: "p3", completed: "p4" },
      },
    },
    createdAt: T,
  },
  properties: [
    property("p0", "Navn", "title"),
    property("p1", "Tilstand", "status", {
      options: [
        option("Klar", "todo"),
        option("Færdig", "complete"),
        option("Droppet", "complete"),
      ],
    }),
    property("p2", "Forfald", "date"),
    property("p3", "Vigtighed", "select"),
    property("p4", "Afsluttet", "date"),
  ],
  views: [],
} as unknown as DatabaseDefinition;

type Call = { operation: string; input: Record<string, unknown> };

let data: Record<string, unknown[]>;
let asked: { name: string; params: Record<string, unknown> }[];
let steps: {
  label: string;
  scope: string | undefined;
  history?: boolean | undefined;
  calls: Call[];
}[];
let ensured: "created" | "trashed";
let handles: Map<string, unknown>;

beforeEach(() => {
  data = {};
  asked = [];
  steps = [];
  ensured = "created";
  handles = new Map();
});
afterEach(cleanup);

const backend = {
  info: { mode: "local", workspaceId: WS, userId: "local", persistent: true },
  live: (name: string, params: Record<string, unknown>) => {
    const key = `${name}:${JSON.stringify(params)}`;
    if (!handles.has(key)) {
      asked.push({ name, params });
      const state: LiveState<unknown> = {
        data: data[name] ?? [],
        isLoading: false,
        error: undefined,
      };
      handles.set(key, { key, getSnapshot: () => state, subscribe: () => () => {} });
    }
    return handles.get(key);
  },
  transaction: async (
    label: string,
    fn: (ops: unknown) => Promise<unknown>,
    options?: { scope?: string; history?: boolean },
  ) => {
    const calls: Call[] = [];
    const record =
      (operation: string, output: unknown = {}) =>
      async (input: Record<string, unknown>) => {
        calls.push({ operation, input });
        return output;
      };
    const result = await fn({
      database: {
        ensureOwned: record("ensureOwned", { state: ensured, definition }),
        createRow: record("createRow"),
        setValues: record("setValues"),
      },
      doc: { restore: record("restore") },
    });
    steps.push({ label, scope: options?.scope, history: options?.history, calls });
    return result;
  },
} as unknown as Backend;

const host = {
  app: {
    backend,
    workspace: backend.info,
    historyScope: () => "app",
    href: (path: string) => path,
    linkClicks: "app",
    notify: () => {},
  },
  contributions: { list: () => [], subscribe: () => () => {} },
} as unknown as HostBridge;

const tab = { id: "tab-1", path: "/tasks", isFocused: true } as unknown as TabInfo;

const show = () =>
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <TasksView tab={tab} />
      </HostProvider>
    </BackendProvider>,
  );

const collection = (id: string, title: string, owner?: object, createdAt = T) =>
  ({ id, title, createdAt, config: { owner } }) as unknown as DatabaseSummaryRow;

const task = (id: string, title: string, properties: object = {}) => ({
  kind: "row",
  key: id,
  row: { id, title, properties, computed: {}, createdAt: T, updatedAt: T },
});

function withTasks(...rows: ReturnType<typeof task>[]) {
  data["database.list"] = [collection(TASKS, "Opgaver", definition.database.config.owner)];
  data["database.get"] = [definition];
  data["database.view"] = [
    ...rows,
    { kind: "meta", key: "meta", total: rows.length, offset: 0, viewType: "list" },
  ];
}

const addBox = () => screen.getByRole("textbox", { name: "Add a task" }) as HTMLInputElement;

test("the collection is the oldest one with the marker, whatever it is called", () => {
  const found = tasksCollection("local", [
    collection("a", "Tasks"),
    collection("b", "Clips", { plugin: "clips", key: "tasks" }),
    collection("c", "Copy", TASKS_OWNER, "2026-11-14T10:00:00.000Z"),
    collection("d", "Opgaver", TASKS_OWNER),
  ]);
  expect(found?.id).toBe("d");
  expect(tasksCollection("local", [collection("a", "Tasks")])).toBeNull();
});

test("a colleague's Tasks, shared or in a teamspace, is not this person's", () => {
  const older = "2026-11-01T10:00:00.000Z";
  const list = [
    { ...collection("a", "Tasks", TASKS_OWNER, older), privateOwnerId: "ben" },
    { ...collection("b", "Tasks", TASKS_OWNER, older), teamspaceId: "general" },
    { ...collection("c", "Tasks", TASKS_OWNER, older), createdBy: "ben" },
  ];
  expect(tasksCollection("ada", list)).toBeNull();
  const own = { ...collection("d", "Tasks", TASKS_OWNER), privateOwnerId: "ada" };
  expect(tasksCollection("ada", [...list, own])?.id).toBe("d");
});

test("the first task makes the collection and the task in one step", async () => {
  show();
  expect(steps).toEqual([]);
  fireEvent.change(addBox(), { target: { value: " Buy milk " } });
  fireEvent.keyDown(addBox(), { key: "Enter" });
  expect(addBox().value).toBe("");
  await waitFor(() => expect(steps).toHaveLength(2));
  expect(steps[0]).toMatchObject({ history: false, calls: [{ operation: "ensureOwned" }] });
  expect(steps[1]).toMatchObject({ scope: "tab-1", history: undefined });
  expect(steps[1]!.calls).toEqual([
    { operation: "createRow", input: { databaseId: TASKS, title: "Buy milk" } },
  ]);
});

test("open tasks are those without a status of the complete group, by due date", () => {
  withTasks(task("t1", "Buy milk"));
  show();
  expect(screen.getByRole("link", { name: "Buy milk" }).getAttribute("href")).toBe("/d/t1");
  const view = asked.find((q) => q.name === "database.view")!.params.view;
  expect(view).toMatchObject({
    config: {
      filter: { propertyId: "p1", op: "notIn", value: ["Færdig", "Droppet"] },
      sorts: [{ propertyId: "p2", direction: "asc" }],
    },
  });
});

test("ticking a task sets the first complete option and today's date", async () => {
  withTasks(task("t1", "Buy milk"));
  show();
  const day = todayIso();
  fireEvent.click(screen.getByRole("checkbox", { name: "Complete Buy milk" }));
  await waitFor(() => expect(steps).toHaveLength(1));
  expect(steps[0]).toEqual({
    label: "Complete task",
    scope: "tab-1",
    calls: [
      {
        operation: "setValues",
        input: { databaseId: TASKS, rowIds: ["t1"], set: { p1: "Færdig", p4: day } },
      },
    ],
  });
});

test("a collection in the trash can be restored", async () => {
  data["doc.get"] = [{ document: { id: TASKS, title: "Tasks", deletedAt: T }, body: null }];
  show();
  expect(screen.getByText("Tasks is in the trash")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Restore" }));
  await waitFor(() => expect(steps).toHaveLength(1));
  expect(steps[0]!.calls[0]).toEqual({ operation: "restore", input: { id: TASKS } });
});

test("adding to a collection in the trash adds nothing and keeps what was typed", async () => {
  ensured = "trashed";
  show();
  fireEvent.change(addBox(), { target: { value: "Buy milk" } });
  fireEvent.keyDown(addBox(), { key: "Enter" });
  await waitFor(() => expect(addBox().value).toBe("Buy milk"));
  expect(steps[0]!.calls.map((c) => c.operation)).toEqual(["ensureOwned"]);
});

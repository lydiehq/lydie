// Page layouts (LYD-488): which properties a page in a collection pins, shows and hides, picked
// by a select value, and the editor that writes them.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge, LiveState } from "@lydie/plugin-api";
import { placeProperties } from "@lydie/plugin-api/databases";
import type { DatabaseProperty, PageLayouts, PropertyType } from "@lydie/plugin-api/databases";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { withPlacement } from "./Layouts.tsx";
import { PropertiesPanel } from "./PropertiesPanel.tsx";

afterEach(cleanup);

const T = "2026-11-13T00:00:00.000Z";
const PAGE = "01928000-0000-0000-0000-000000000000";
const DB = "01934000-0000-0000-0000-000000000000";
const BUG = "01960000-0000-0000-0000-000000000001";
const OTHER = "01960000-0000-0000-0000-000000000002";

const prop = (id: string, name: string, type: PropertyType, config = {}): DatabaseProperty => ({
  id,
  workspaceId: "ws",
  databaseId: DB,
  name,
  type,
  key: type === "title" ? "name" : name,
  config,
  sortKey: id,
  createdAt: T,
  updatedAt: T,
  deletedAt: null,
});

const P = {
  title: prop("01958000-0000-0000-0000-000000000000", "Name", "title"),
  kind: prop("01958000-0000-0000-0000-000000000001", "Kind", "select", {
    options: [
      { id: "01958000-0000-0000-0000-0000000000a1", name: "Bug", color: "red" },
      { id: "01958000-0000-0000-0000-0000000000a2", name: "Idea", color: "blue" },
    ],
  }),
  severity: prop("01958000-0000-0000-0000-000000000002", "Severity", "number"),
  steps: prop("01958000-0000-0000-0000-000000000003", "Steps", "text"),
  notes: prop("01958000-0000-0000-0000-000000000004", "Notes", "text"),
};

const LAYOUTS: PageLayouts = {
  by: P.kind.id,
  layouts: [
    { id: OTHER, name: "Default", match: [], pinned: [], hidden: [P.steps.id] },
    { id: BUG, name: "Bug", match: ["Bug"], pinned: [P.severity.id], hidden: [P.notes.id] },
  ],
};

let rows: Record<string, unknown[]>;
let executed: { id: string; input: unknown }[];

beforeEach(() => {
  executed = [];
});

function setup(kind: string, pageLayouts: PageLayouts | null = LAYOUTS) {
  const page = {
    id: PAGE,
    workspaceId: "ws",
    parentId: DB,
    title: "Crash on save",
    sortKey: "a",
    properties: { Kind: kind, Severity: 3, Steps: "Open, save", Notes: "n" },
    createdAt: T,
    updatedAt: T,
    deletedAt: null,
  };
  const config = {
    filter: null,
    templateIds: [],
    extra: {},
    ...(pageLayouts ? { pageLayouts } : {}),
  };
  rows = {
    [`doc.get:${PAGE}`]: [{ document: page, body: null }],
    [`database.get:${DB}`]: [
      { database: { id: DB, workspaceId: "ws", config }, properties: Object.values(P), views: [] },
    ],
  };
}

const keyOf = (name: string, params: Record<string, string>) =>
  `${name}:${params.id ?? params.databaseId ?? params.parentId ?? params.workspaceId}`;

const backend = {
  info: { mode: "local", workspaceId: "ws", persistent: true },
  execute: async (id: string, input: unknown) => {
    executed.push({ id, input });
    return {};
  },
  live: (name: string, params: Record<string, string>) => {
    const key = keyOf(name, params);
    const data = name === "database.view" ? [] : (rows[key] ?? []);
    const state: LiveState<unknown> = { data, isLoading: false, error: undefined };
    return { key, getSnapshot: () => state, subscribe: () => () => {} };
  },
  query: async (name: string, params: Record<string, string>) => rows[keyOf(name, params)] ?? [],
} as unknown as Backend;

const host = {
  app: {
    storage: { get: () => null, set() {} },
    notify(options: unknown) {
      throw new Error(`notified: ${JSON.stringify(options)}`);
    },
    historyScope: () => "default",
  },
  contributions: { list: () => [], subscribe: () => () => {} },
  tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
} as unknown as HostBridge;

function show() {
  return render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <PropertiesPanel docId={PAGE} tab={null} fallback={null} />
      </HostProvider>
    </BackendProvider>,
  );
}

const names = (el: HTMLElement) =>
  [...el.querySelectorAll("[data-property]")].map((x) => x.getAttribute("data-property"));

describe("placing properties", () => {
  test("splits by the layout, pinned in the order pinned", () => {
    const layout = { ...LAYOUTS.layouts[1]!, pinned: [P.steps.id, P.severity.id] };
    const placed = placeProperties(Object.values(P), layout);
    expect(placed.pinned.map((p) => p.name)).toEqual(["Steps", "Severity"]);
    expect(placed.shown.map((p) => p.name)).toEqual(["Kind"]);
    expect(placed.hidden.map((p) => p.name)).toEqual(["Notes"]);
    expect(placeProperties(Object.values(P), null).shown.length).toBe(4);
  });

  test("moving a property takes it out of its old place", () => {
    const layout = LAYOUTS.layouts[1]!;
    expect(withPlacement(layout, P.notes.id, "pinned")).toMatchObject({
      pinned: [P.severity.id, P.notes.id],
      hidden: [],
    });
    expect(withPlacement(layout, P.severity.id, "shown")).toMatchObject({ pinned: [] });
  });
});

describe("a page in a collection with layouts", () => {
  test("a bug pins Severity and hides Notes behind more", async () => {
    setup("Bug");
    show();
    const pinned = screen.getByTestId("pinned-properties");
    expect(names(pinned)).toEqual(["Severity"]);
    const list = screen.getByRole("button", { name: /^Properties/ }).closest("section")!;
    expect(names(list)).toEqual(["Severity", "Kind", "Steps"]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "1 more property" }));
    });
    expect(names(list)).toEqual(["Severity", "Kind", "Steps", "Notes"]);
  });

  test("another kind gets the layout without a match", () => {
    setup("Idea");
    show();
    expect(screen.queryByTestId("pinned-properties")).toBeNull();
    expect(screen.getByRole("button", { name: "1 more property" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Page layout" }).textContent).toBe("Default");
  });

  test("without layouts every property shows", () => {
    setup("Bug", null);
    show();
    expect(screen.queryByTestId("pinned-properties") === null).toBe(true);
    expect(screen.queryByText(/more propert/)).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Edit / }).length).toBe(4);
  });

  test("the editor writes the layouts with database.update", async () => {
    setup("Bug");
    show();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Page layout" }));
    });
    const editor = await screen.findByTestId("layout-editor");
    // Opens on this page's layout.
    expect(
      within(editor).getByRole("button", { name: /^Bug/, pressed: true }).textContent,
    ).toContain("this page");
    await act(async () => {
      fireEvent.click(within(editor).getByRole("button", { name: "New layout" }));
    });
    const update = executed.find((e) => e.id === "database.update")!.input as {
      id: string;
      pageLayouts: PageLayouts;
    };
    expect(update.id).toBe(DB);
    expect(update.pageLayouts.by).toBe(P.kind.id);
    expect(update.pageLayouts.layouts.map((l) => l.name)).toEqual(["Default", "Bug", "Layout 3"]);
  });
});

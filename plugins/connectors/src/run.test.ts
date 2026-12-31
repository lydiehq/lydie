import { describe, expect, test } from "bun:test";

import type { AppApi } from "@lydie/plugin-api";
import type { DatabaseDefinition } from "@lydie/plugin-api/databases";
import type { SourceDef, SourceItem } from "@lydie/plugin-api/sources";

import { bestMatch, BusyError, connect, disconnect, runningLabel, syncNow } from "./run.ts";
import { letterboxd } from "./sources/letterboxd.ts";
import { openLibrary } from "./sources/open-library.ts";
import { rss } from "./sources/rss.ts";

type View = DatabaseDefinition["views"][number];
type Property = DatabaseDefinition["properties"][number];
type Call = { op: string; input: any };

const prop = (key: string, type: string, id = `p-${key}`) =>
  ({ id, key, name: key, type, config: {} }) as unknown as Property;

const view = (id: string, type: string, config: Record<string, unknown> = {}) =>
  ({ id, name: id, type, config: { columns: [], layout: {}, ...config } }) as unknown as View;

// An app whose backend answers `database.get` with `definition` and records the operations a
// transaction runs.
function fakeApp(definition: { properties: Property[]; views: View[] }) {
  const calls: Call[] = [];
  const record = (op: string) => async (input: unknown) => void calls.push({ op, input });
  const ops = {
    database: {
      update: record("update"),
      changeSchema: record("changeSchema"),
      changeViews: record("changeViews"),
    },
  };
  const app = {
    backend: {
      query: async (name: string) => (name === "database.get" ? [{ id: "db", ...definition }] : []),
      transaction: async (_label: string, fn: (o: typeof ops) => Promise<unknown>) => fn(ops),
    },
    historyScope: () => "default",
  } as unknown as AppApi;
  return { app, calls };
}

const added = (calls: Call[]) =>
  calls.filter((c) => c.op === "changeViews" && c.input.add).flatMap((c) => c.input.add);
const updated = (calls: Call[]) =>
  calls.filter((c) => c.op === "changeViews" && c.input.update).flatMap((c) => c.input.update);

describe("connect", () => {
  test("a fresh collection gets the source, its properties and a board without its bookkeeping", async () => {
    const { app, calls } = fakeApp({ properties: [prop("Title", "title")], views: [] });
    await connect(app, "db", openLibrary, {});
    expect(calls[0]).toEqual({
      op: "update",
      input: { id: "db", source: { connector: "open-library", settings: {} } },
    });
    expect(added(calls)).toEqual([
      {
        name: "Shelf",
        type: "board",
        config: {
          groupBy: { propertyId: "Status", direction: "asc" },
          columns: [
            { propertyId: "Link", visible: false },
            { propertyId: "Cover", visible: false },
            { propertyId: "Pages", visible: false },
          ],
        },
      },
    ]);
    expect(updated(calls)).toEqual([]);
  });

  test("connecting again changes no views and no properties", async () => {
    const first = fakeApp({ properties: [], views: [] });
    await connect(first.app, "db", letterboxd, { username: "samexample" });
    const views = added(first.calls).map((v: View, i: number) => ({ ...v, id: `v${i}` }));
    const properties = ["Link", ...letterboxd.fields.map((f) => f.key)].map((k) =>
      prop(k, "text", k),
    );
    const again = fakeApp({ properties, views });
    await connect(again.app, "db", letterboxd, { username: "samexample" });
    expect(again.calls.map((c) => c.op)).toEqual(["update"]);
  });

  test("the person's boards and lists keep what they show, without the new bookkeeping", async () => {
    const properties = [prop("Title", "title"), prop("Link", "url", "p-link")];
    const board = view("mine", "board", {
      layout: { cover: { type: "pageContent" }, cardSize: 240 },
      columns: [
        { propertyId: "p-link", visible: true },
        { propertyId: "Title", visible: true },
      ],
    });
    const { app, calls } = fakeApp({ properties, views: [board, view("table", "table")] });
    await connect(app, "db", openLibrary, {});
    expect(added(calls)).toEqual([]);
    // No layout in the change: what it says of images stays as it is.
    expect(updated(calls)).toEqual([
      {
        view: "mine",
        config: {
          columns: [
            { propertyId: "p-link", visible: true },
            { propertyId: "Title", visible: true },
            { propertyId: "Cover", visible: false },
            { propertyId: "Pages", visible: false },
          ],
        },
      },
    ]);
  });

  test("the person's own property with a field's name is used under its key", async () => {
    const own = { ...prop("img", "files", "p-img"), name: "cover" } as Property;
    const { app, calls } = fakeApp({ properties: [own], views: [] });
    await connect(app, "db", openLibrary, {});
    const [board] = added(calls);
    expect(board.config.columns).toContainEqual({ propertyId: "img", visible: false });
  });

  test("a collection that is gone says so", async () => {
    const { app } = fakeApp({ properties: [], views: [] });
    (app.backend.query as unknown) = async () => [];
    await expect(connect(app, "db", rss, {})).rejects.toThrow("This collection is gone.");
  });
});

describe("helpers", () => {
  test("bestMatch takes the result with the page's title, and nothing when none has it", () => {
    const item = (title: string, year?: number): SourceItem => ({
      link: `https://x/${title}/${year}`,
      title,
      values: year ? { Year: year } : {},
    });
    expect(bestMatch("the hobbit", [item("Hobbit companion"), item("The Hobbit")])!.title).toBe(
      "The Hobbit",
    );
    // A different film or book is not a match, however high the search ranks it.
    expect(bestMatch("x", [item("A"), item("B")])).toBeNull();
    expect(bestMatch("The Hobbit", [item("The Hobbit Companion")])).toBeNull();
    expect(bestMatch("x", [])).toBeNull();
    // Accents, punctuation and a subtitle aside.
    expect(bestMatch("Amelie", [item("Other"), item("Amélie")])!.title).toBe("Amélie");
    expect(bestMatch("Thinking in Systems", [item("Thinking in Systems: A Primer")])!.title).toBe(
      "Thinking in Systems: A Primer",
    );
    expect(bestMatch("Alien", [item("Aliens"), item("Alien (film)")])!.title).toBe("Alien (film)");
    // A year at the end tells remakes apart, and a year that is part of the title stays one.
    const dunes = [item("Dune", 1984), item("Dune", 2021)];
    expect(bestMatch("Dune (2021)", dunes)!.values).toEqual({ Year: 2021 });
    expect(bestMatch("Dune 1984", dunes)!.values).toEqual({ Year: 1984 });
    expect(bestMatch("Dune (2000)", dunes)).toBeNull();
    expect(bestMatch("Dune (2000)", [item("Dune")])!.title).toBe("Dune");
    expect(bestMatch("Blade Runner 2049", [item("Blade Runner 2049", 2017)])!.title).toBe(
      "Blade Runner 2049",
    );
    expect(bestMatch("1917", [item("1917", 2019)])!.title).toBe("1917");
  });
});

describe("one task per collection", () => {
  // A feed whose pull waits until the test answers it, in an app that records what is written.
  function pending() {
    let answer!: (items: SourceItem[]) => void;
    const source = {
      id: "test-feed",
      name: "Test feed",
      kind: "feed",
      fields: [],
      settings: [],
      pull: () => new Promise<SourceItem[]>((resolve) => (answer = resolve)),
    } as unknown as SourceDef;
    const written: string[] = [];
    const toasts: { kind?: string; title: string }[] = [];
    const app = {
      backend: {
        execute: async (op: string) => void written.push(op),
        query: async (op: string) => void written.push(op),
        transaction: async (label: string) => void written.push(label),
      },
      storage: { set: (key: string) => void written.push(key) },
      notify: (toast: { kind?: string; title: string }) => void toasts.push(toast),
      historyScope: () => "default",
    } as unknown as AppApi;
    return { source, app, written, toasts, answer: (items: SourceItem[]) => answer(items) };
  }

  test("while a sync runs, disconnecting and a second sync are refused and nothing is written", async () => {
    const { source, app, written, toasts, answer } = pending();
    const sync = syncNow(app, "busy-db", source, {}, { quiet: true });
    expect(runningLabel("busy-db")).toBe("Syncing…");
    await expect(disconnect(app, "busy-db", source)).rejects.toBeInstanceOf(BusyError);
    expect(await syncNow(app, "busy-db", source, {})).toBeNull();
    expect(toasts).toEqual([{ kind: "info", title: "Wait until “Syncing” finishes." }]);
    expect(written).toEqual([]);
    answer([]);
    await sync;
    expect(runningLabel("busy-db")).toBeNull();
  });

  test("a sync cancelled while its feed was read writes nothing", async () => {
    const { source, app, written, answer } = pending();
    const controller = new AbortController();
    const sync = syncNow(app, "aborted-db", source, {}, { quiet: true, signal: controller.signal });
    controller.abort();
    answer([{ link: "https://x/1", title: "One", values: {} }]);
    expect(await sync).toBeNull();
    expect(written).toEqual([]);
  });
});

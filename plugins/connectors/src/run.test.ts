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
  test("a fresh collection gets the source, its properties, a board and a list of covers", async () => {
    const { app, calls } = fakeApp({ properties: [prop("Title", "title")], views: [] });
    await connect(app, "db", openLibrary, {});
    expect(calls[0]).toEqual({
      op: "update",
      input: { id: "db", source: { connector: "open-library", settings: {} } },
    });
    const [board, list] = added(calls);
    expect(board).toMatchObject({
      name: "Shelf",
      type: "board",
      config: {
        groupBy: { propertyId: "Status", direction: "asc" },
        layout: { cover: { type: "property", propertyId: "Cover" }, coverStyle: "book" },
      },
    });
    expect(list).toEqual({
      name: "Bookshelf",
      type: "list",
      config: {
        columns: [
          { propertyId: "Link", visible: false },
          { propertyId: "Cover", visible: false },
          { propertyId: "Pages", visible: false },
        ],
        layout: { cover: { type: "property", propertyId: "Cover" }, coverStyle: "book" },
      },
    });
    expect(updated(calls)).toEqual([]);
  });

  test("a feed without a list (RSS) gets only its board, flat", async () => {
    const { app, calls } = fakeApp({ properties: [], views: [] });
    await connect(app, "db", rss, { url: "https://a.example.com/feed" });
    const views = added(calls);
    expect(views.map((v: View) => v.type)).toEqual(["board"]);
    expect(views[0].config.layout).toEqual({ cover: { type: "property", propertyId: "Image" } });
    expect(views[0].config.groupBy).toEqual({ propertyId: "Published", direction: "desc" });
  });

  test("connecting again adds no views and changes no boards that show a cover", async () => {
    const first = fakeApp({ properties: [], views: [] });
    await connect(first.app, "db", letterboxd, { username: "samexample" });
    const views = added(first.calls).map((v: View, i: number) => ({ ...v, id: `v${i}` }));
    expect(views.map((v: View) => [v.type, v.config.layout.coverStyle])).toEqual([
      ["board", "cassette"],
      ["list", "cassette"],
    ]);
    const properties = ["Link", ...letterboxd.fields.map((f) => f.key)].map((k) =>
      prop(k, "text", k),
    );
    const again = fakeApp({ properties, views });
    await connect(again.app, "db", letterboxd, { username: "samexample" });
    expect(added(again.calls)).toEqual([]);
    expect(updated(again.calls)).toEqual([]);
    expect(again.calls.some((c) => c.op === "changeSchema")).toBe(false);
  });

  test("existing boards get the cover only when they show none", async () => {
    const properties = [prop("Title", "title"), prop("Link", "url", "p-link")];
    const covered = view("covered", "board", { layout: { cover: { type: "pageContent" } } });
    const bare = view("bare", "board", {
      layout: { cardSize: 240 },
      columns: [
        { propertyId: "p-link", visible: true },
        { propertyId: "Title", visible: true },
      ],
    });
    const table = view("table", "table");
    const { app, calls } = fakeApp({ properties, views: [covered, bare, table] });
    await connect(app, "db", openLibrary, {});
    // A board exists, so no new one; no list yet, so the list.
    expect(added(calls).map((v: View) => v.type)).toEqual(["list"]);
    expect(updated(calls)).toEqual([
      {
        view: "bare",
        config: {
          layout: {
            cardSize: 240,
            cover: { type: "property", propertyId: "Cover" },
            coverStyle: "book",
          },
          // The person's Link column (by id) moves to the hidden ones at the end.
          columns: [
            { propertyId: "Title", visible: true },
            { propertyId: "Link", visible: false },
            { propertyId: "Cover", visible: false },
            { propertyId: "Pages", visible: false },
          ],
        },
      },
    ]);
  });

  test("an existing list without an image gets the source's, and no second list is added", async () => {
    const properties = [prop("Title", "title")];
    const list = view("mine", "list", { columns: [{ propertyId: "Title", visible: true }] });
    const { app, calls } = fakeApp({ properties, views: [list] });
    await connect(app, "db", openLibrary, {});
    expect(added(calls).map((v: View) => v.type)).toEqual(["board"]);
    expect(updated(calls)).toEqual([
      {
        view: "mine",
        config: {
          layout: { cover: { type: "property", propertyId: "Cover" }, coverStyle: "book" },
          columns: [
            { propertyId: "Title", visible: true },
            { propertyId: "Link", visible: false },
            { propertyId: "Cover", visible: false },
            { propertyId: "Pages", visible: false },
          ],
        },
      },
    ]);
  });

  test("views showing the source's image in no style get its style, and only that", async () => {
    const properties = [prop("Cover", "files", "p-cover")];
    const byKey = view("byKey", "board", {
      layout: { cover: { type: "property", propertyId: "Cover" }, cardSize: 200 },
    });
    const byId = view("byId", "list", {
      layout: { cover: { type: "property", propertyId: "p-cover" } },
    });
    const other = view("other", "board", {
      layout: { cover: { type: "property", propertyId: "p-other" } },
    });
    const { app, calls } = fakeApp({ properties, views: [byKey, byId, other] });
    await connect(app, "db", openLibrary, {});
    expect(updated(calls)).toEqual([
      {
        view: "byKey",
        config: {
          layout: {
            cover: { type: "property", propertyId: "Cover" },
            cardSize: 200,
            coverStyle: "book",
          },
        },
      },
      {
        view: "byId",
        config: {
          layout: { cover: { type: "property", propertyId: "p-cover" }, coverStyle: "book" },
        },
      },
    ]);
  });

  test("a style the person chose stays, with or without a cover", async () => {
    const styled = view("styled", "board", {
      layout: { cover: { type: "property", propertyId: "Poster" }, coverStyle: "flat" },
    });
    const bareFlat = view("bareFlat", "board", { layout: { coverStyle: "flat" } });
    const { app, calls } = fakeApp({ properties: [], views: [styled, bareFlat] });
    await connect(app, "db", letterboxd, { username: "x" });
    const updates = updated(calls);
    expect(updates.map((u: { view: string }) => u.view)).toEqual(["bareFlat"]);
    expect(updates[0].config.layout).toEqual({
      coverStyle: "flat",
      cover: { type: "property", propertyId: "Poster" },
    });
  });

  test("a source without a list (RSS) leaves the person's lists alone", async () => {
    const { app, calls } = fakeApp({ properties: [], views: [view("mine", "list")] });
    await connect(app, "db", rss, { url: "https://a.example.com/feed" });
    expect(updated(calls)).toEqual([]);
  });

  test("the person's own property with a field's name is used under its key", async () => {
    const own = { ...prop("img", "files", "p-img"), name: "cover" } as Property;
    const { app, calls } = fakeApp({ properties: [own], views: [] });
    await connect(app, "db", openLibrary, {});
    const [board] = added(calls);
    expect(board.config.layout.cover).toEqual({ type: "property", propertyId: "img" });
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

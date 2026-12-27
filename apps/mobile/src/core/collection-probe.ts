// Dev builds only: an end-to-end check of the collection screen inside the app, started from Home
// when the bundle is built with EXPO_PUBLIC_COLLECTION_PROBE=1. Home loads this file behind that
// check, so other bundles do not contain it. It makes a collection with a few views, opens it,
// follows what the screens draw and edits through them. The result goes to Documents/collection-probe.json, with how long
// a view of 5,000 rows takes when the setting is "long".
import type { GroupKey } from "@lydie/contract";
import { queries } from "@lydie/store";
import { File, Paths } from "expo-file-system";
import type { useRouter } from "expo-router";

import type { CollectionProbeHooks, ProbeCard } from "./collection-probe-hooks";
import { rememberedView } from "./collection-view";
import type { Core } from "./core-host";

type Screen = Parameters<CollectionProbeHooks["screen"]>[0];
type List = Parameters<CollectionProbeHooks["list"]>[0];
type Cell = Parameters<CollectionProbeHooks["cell"]>[0];
type Filter = Parameters<CollectionProbeHooks["filter"]>[0];
type Views = Parameters<CollectionProbeHooks["views"]>[0];
type Head = Parameters<CollectionProbeHooks["head"]>[0];
type Field = Parameters<CollectionProbeHooks["field"]>[0];
type Board = Parameters<CollectionProbeHooks["board"]>[0];
type Calendar = Parameters<CollectionProbeHooks["calendar"]>[0];
type Chart = Parameters<CollectionProbeHooks["chart"]>[0];
type Moving = Parameters<CollectionProbeHooks["moving"]>[0];
type Sheet = Parameters<CollectionProbeHooks["sheet"]>[0];
type Menu = Parameters<CollectionProbeHooks["menu"]>[0];
type Trash = Parameters<CollectionProbeHooks["trash"]>[0];
type MovingPage = Parameters<CollectionProbeHooks["movingPage"]>[0];

export async function runCollectionProbe(
  core: Core,
  router: ReturnType<typeof useRouter>,
  mode: "full" | "long" = "full",
): Promise<void> {
  const steps: { name: string; ok: boolean; detail: unknown }[] = [];
  const timings: Record<string, number> = {};
  const check = (name: string, ok: boolean, detail?: unknown) => steps.push({ name, ok, detail });
  let screen: Screen | null = null;
  let list: List | null = null;
  const cells = new Map<string, Cell>();
  let filter: Filter | null = null;
  let views: Views | null = null;
  const heads: Head[] = [];
  const fields = new Map<string, Field>();
  const sheets = new Map<string, Sheet>();
  let board: Board | null = null;
  const columns = new Map<GroupKey, readonly ProbeCard[]>();
  let calendar: Calendar | null = null;
  let chart: Chart | null = null;
  let moving: Moving | null = null;
  const menus = new Map<string, Menu>();
  let movingPage: MovingPage | null = null;
  let undo: (() => void) | null = null;
  let trash: Trash | null = null;
  (globalThis as { __collectionProbe?: CollectionProbeHooks }).__collectionProbe = {
    screen: (shown) => {
      screen = shown;
    },
    list: (shown) => {
      list = shown;
    },
    cell: (shown) => void cells.set(`${shown.pageId} ${shown.name}`, shown),
    filter: (shown) => {
      filter = shown;
    },
    views: (shown) => {
      views = shown;
    },
    head: (shown) => {
      if (heads.at(-1)?.height !== shown.height || heads.at(-1)?.pageId !== shown.pageId)
        heads.push(shown);
      else heads[heads.length - 1] = shown;
    },
    field: (shown) => void fields.set(`${shown.pageId} ${shown.name}`, shown),
    sheet: (shown) => void sheets.set(shown.name, shown),
    board: (shown) => {
      board = shown;
    },
    column: ({ key, rows }) => void columns.set(key, rows),
    calendar: (shown) => {
      calendar = shown;
    },
    chart: (shown) => {
      chart = shown;
    },
    moving: (shown) => {
      moving = shown;
    },
    menu: (shown) => void menus.set(shown.pageId, shown),
    movingPage: (shown) => {
      movingPage = shown;
    },
    undo: (shown) => {
      undo = shown;
    },
    trash: (shown) => {
      trash = shown;
    },
  };
  const current = () => screen;
  const currentList = () => list;
  const currentFilter = () => filter;
  const currentViews = () => views;
  const currentBoard = () => board;
  const currentCalendar = () => calendar;
  const currentChart = () => chart;
  const currentMoving = () => moving;
  const currentMovingPage = () => movingPage;
  const currentUndo = () => undo;
  const currentTrash = () => trash;
  const lines = (viewId: string) =>
    list?.viewId === viewId && !list.isLoading ? list.lines : undefined;
  const shows = async (name: string, viewId: string, expected: string[]) => {
    const seen = await waitFor(
      () => lines(viewId),
      (now) => JSON.stringify(now) === JSON.stringify(expected),
    );
    check(name, JSON.stringify(seen) === JSON.stringify(expected), seen);
  };

  try {
    const { ops } = core.runtime;
    const made = await ops.database.create({
      workspaceId: core.workspaceId,
      title: "Collection probe",
    });
    const databaseId = made.database.id;
    const table = made.views[0]!;
    const status = await ops.database.addProperty({
      databaseId,
      name: "Status",
      type: "status",
      config: {
        options: [
          { name: "Todo", color: "red", group: "todo" },
          { name: "Doing", color: "blue", group: "inProgress" },
          { name: "Done", color: "green", group: "complete" },
        ],
      },
    });
    const due = await ops.database.addProperty({ databaseId, name: "Due", type: "date" });
    const points = await ops.database.addProperty({ databaseId, name: "Points", type: "number" });
    const twice = await ops.database.addProperty({
      databaseId,
      name: "Twice",
      type: "formula",
      config: { expression: "Points * 2" },
    });
    await ops.database.addProperty({ databaseId, name: "Note", type: "text" });
    await ops.database.addProperty({ databaseId, name: "Paid", type: "checkbox" });
    await ops.database.writeRows({
      databaseId,
      rows: [
        { title: "Paint", values: { Status: "Todo", Due: "2027-01-05", Points: 1 } },
        { title: "Plan", values: { Status: "Doing", Due: "2027-01-04", Points: 3 } },
        { title: "Buy", values: { Status: "Todo", Due: "2027-01-06", Points: 2 } },
      ],
    });
    const grouped = await ops.database.createView({
      databaseId,
      name: "By status",
      type: "table",
      config: {
        groupBy: { propertyId: status.id },
        sorts: [{ propertyId: twice.id, direction: "desc" }],
      },
    });
    const cards = await ops.database.createView({
      databaseId,
      name: "Board",
      type: "board",
      config: { groupBy: { propertyId: status.id } },
    });
    const checklist = await ops.database.createView({
      databaseId,
      name: "Checklist",
      type: "list",
      config: {},
    });
    const planned = await ops.database.createView({
      databaseId,
      name: "Calendar",
      type: "calendar",
      config: { layout: { calendarPropertyId: due.id } },
    });
    const sums = await ops.database.createView({
      databaseId,
      name: "Points by status",
      type: "chart",
      config: {
        groupBy: { propertyId: status.id },
        layout: { chart: { kind: "bar", measure: "sum", measurePropertyId: points.id } },
      },
    });

    router.push({ pathname: "/d/[id]", params: { id: databaseId } });
    await shows("the first view opens with its rows", table.id, ["Paint", "Plan", "Buy"]);

    current()?.choose(grouped.id);
    await shows("a grouped view, sorted by a formula", grouped.id, [
      "# Todo",
      "Buy",
      "Paint",
      "# Doing",
      "Plan",
    ]);
    const kept = await waitFor(
      () => rememberedView(core.store, databaseId),
      (viewId) => viewId === grouped.id,
    );
    check("the open view is remembered", kept === grouped.id, kept);

    current()?.choose(sums.id);
    const drawn = await waitFor(currentChart, (shown) => shown?.chart?.kind === "bars");
    const bars =
      drawn?.chart?.kind === "bars" ? drawn.chart.marks.map((m) => `${m.label}: ${m.text}`) : null;
    check(
      "a chart sums its groups",
      JSON.stringify(bars) === JSON.stringify(["Todo: 3", "Doing: 3", "Done: 0"]),
      drawn?.chart,
    );

    current()?.choose(table.id);
    await waitFor(
      () => current()?.view.id,
      (viewId) => viewId === table.id,
    );
    current()?.newRow();
    const rows = await waitFor(
      () => core.store.query(queries.children(core.workspaceId, databaseId)),
      (children) => children.length === 4,
    );
    check(
      "the toolbar makes a row",
      rows.length === 4,
      rows.map((row) => row.title),
    );
    await pause(1_000);
    router.back();
    await shows("the new row is in the view", table.id, ["Paint", "Plan", "Buy", "Untitled"]);

    const store = async (id: string) => (await core.store.getDoc(id))?.document.properties ?? {};
    const titled = (title: string) => rows.find((row) => row.title === title)?.id ?? "";

    current()?.search("pla");
    await shows("a search narrows the list", table.id, ["Plan"]);
    current()?.search("");
    await shows("and ends", table.id, ["Paint", "Plan", "Buy", "Untitled"]);

    const paint = titled("Paint");
    const beside = currentList()?.columns;
    check(
      "a table has its columns",
      JSON.stringify(beside) ===
        JSON.stringify(["Status", "Due", "Points", "Twice", "Note", "Paid"]),
      beside,
    );
    // Only the columns near the screen are drawn, and the box is the last.
    cells.get(`${paint} Status`)?.press();
    const fromCell = await waitFor(
      () => sheets.get("Status"),
      (found) => found !== undefined,
    );
    await pause(600);
    fromCell?.write("Done");
    const celled = await waitFor(
      () => store(paint),
      (values) => values.Status === "Done",
    );
    check("a cell is edited in a sheet", celled.Status === "Done", celled);
    fromCell?.write("Todo");
    await waitFor(
      () => store(paint),
      (values) => values.Status === "Todo",
    );
    sheets.clear();
    router.back();
    await pause(600);

    const toFilter = { collection: databaseId, view: table.id };
    router.push({ pathname: "/collection-filter", params: toFilter });
    (await waitFor(currentFilter, (found) => found !== null))?.change({
      filter: { type: "condition", propertyId: status.id, op: "eq", value: "Todo" },
      sorts: [{ propertyId: points.id, direction: "desc" }],
    });
    await shows("a filter and a sort of one's own", table.id, ["Buy", "Paint"]);
    const said = await waitFor(currentFilter, (found) => found?.lines.length === 2);
    check(
      "the sheet says them",
      JSON.stringify(said?.lines) === JSON.stringify(["Points desc", "Status is Todo"]),
      said?.lines,
    );
    const savedView = async () =>
      (await ops.database.get({ id: databaseId })).views.find((v) => v.id === table.id);
    check("and the view is as it was", (await savedView())?.config.filter === null);
    said?.change({ columns: [{ propertyId: points.id, visible: false }] });
    const fewer = await waitFor(
      () => currentList()?.columns,
      (names) => names?.includes("Points") === false,
    );
    check("a property of the view is hidden", fewer?.includes("Points") === false, fewer);
    said?.change({
      filter: null,
      sorts: [],
      groupBy: { propertyId: status.id, direction: "desc" },
    });
    await shows("the person's own groups", table.id, [
      "# Doing",
      "Plan",
      "# Todo",
      "Paint",
      "Buy",
      "# null",
      "Untitled",
    ]);
    said?.change(null);
    await shows("until they are reset", table.id, ["Paint", "Plan", "Buy", "Untitled"]);
    await pause(600);
    router.back();
    await pause(600);

    router.push({ pathname: "/collection-views", params: { collection: databaseId } });
    const offeredViews = await waitFor(currentViews, (found) => found !== null);
    check("the views are listed", offeredViews?.names.length === 6, offeredViews?.names);
    await pause(600);
    offeredViews?.pick("By status");
    await waitFor(
      () => current()?.view.id,
      (viewId) => viewId === grouped.id,
    );
    check("and one opens", current()?.view.id === grouped.id, current()?.view.name);
    await pause(600);

    cells.clear();
    current()?.choose(checklist.id);
    const box = await waitFor(
      () => cells.get(`${titled("Plan")} Paid`),
      (found) => found !== undefined,
    );
    box?.press();
    const ticked = await waitFor(
      () => store(titled("Plan")),
      (values) => values.Paid === true,
    );
    check("a list's row is ticked in its place", ticked.Paid === true, ticked);
    current()?.choose(table.id);
    await pause(600);

    router.push({ pathname: "/d/[id]", params: { id: paint } });
    const head = await waitFor(
      () => heads.findLast((shown) => shown.pageId === paint),
      (shown) => shown?.lines.includes("Twice: 2") ?? false,
    );
    const expected = [
      "Status: Todo",
      "Due: Jan 5, 2027",
      "Points: 1",
      "Twice: 2",
      "Note: ",
      "Paid: ",
    ];
    check(
      "a row's page has its properties above its text",
      JSON.stringify(head?.lines) === JSON.stringify(expected),
      head?.lines,
    );
    const heights = heads.filter((shown) => shown.pageId === paint).map((shown) => shown.height);
    check("the head keeps its height while the values are read", heights.length === 1, heights);

    const field = (name: string) =>
      waitFor(
        () => fields.get(`${paint} ${name}`),
        (found) => found !== undefined,
      );
    (await field("Note"))?.type?.("Call first");
    const noted = await waitFor(
      () => store(paint),
      (values) => values.Note === "Call first",
    );
    check("a text typed in place is written", noted.Note === "Call first", noted);
    (await field("Paid"))?.toggle?.(true);
    const paid = await waitFor(
      () => store(paint),
      (values) => values.Paid === true,
    );
    check("a switch is written", paid.Paid === true, paid);

    head?.open("Status");
    const sheet = await waitFor(
      () => sheets.get("Status"),
      (found) => found !== undefined,
    );
    check(
      "the sheet offers the options",
      JSON.stringify(sheet?.choices) === JSON.stringify(["Todo", "Doing", "Done"]),
      sheet?.choices,
    );
    await pause(600);
    sheet?.write("Doing");
    const doing = await waitFor(
      () => heads.findLast((shown) => shown.pageId === paint)?.lines[0],
      (line) => line === "Status: Doing",
    );
    check("an option picked in the sheet shows in the head", doing === "Status: Doing", doing);
    router.back();
    await pause(600);
    router.back();
    await pause(600);

    current()?.choose(grouped.id);
    await waitFor(
      () => current()?.view.id,
      (viewId) => viewId === grouped.id,
    );
    const before = new Set(rows.map((row) => row.id));
    current()?.newRow("Done");
    const inGroup = await waitFor(
      async () =>
        (await core.store.query(queries.children(core.workspaceId, databaseId))).find(
          (row) => !before.has(row.id),
        ),
      (row) => row?.properties.Status === "Done",
    );
    check("a row made in a group has its value", inGroup?.properties.Status === "Done", inGroup);
    await pause(1_000);
    router.back();
    await pause(600);

    current()?.choose(cards.id);
    const doingCards = await waitFor(
      () => columns.get("Doing")?.map((row) => row.title),
      (titles) => titles?.length === 2,
    );
    check("a board's column has its rows", doingCards?.length === 2, doingCards);
    const plan = columns.get("Doing")?.find((row) => row.title === "Plan");
    if (plan) currentBoard()?.move(plan, "Doing");
    const groups = await waitFor(currentMoving, (found) => (found?.groups.length ?? 0) > 0);
    await pause(600);
    groups?.pick("Todo");
    const moved = await waitFor(
      () => store(titled("Plan")),
      (values) => values.Status === "Todo",
    );
    check("a card moves to another column", moved.Status === "Todo", moved);
    const left = await waitFor(
      () => columns.get("Doing")?.map((row) => row.title),
      (titles) => titles?.length === 1,
    );
    check("and leaves the one it was in", left?.length === 1, left);
    const lastInTodo = columns.get("Todo")?.at(-1);
    if (lastInTodo) currentBoard()?.drop(lastInTodo, "Todo", 1, 0);
    const dropped = await waitFor(
      () => columns.get("Doing")?.map((row) => row.id),
      (ids) => ids?.[0] === lastInTodo?.id,
    );
    check("a card dropped first in a column is first", dropped?.[0] === lastInTodo?.id, dropped);
    const landed = await store(lastInTodo?.id ?? "");
    check("and has the column's value", landed.Status === "Doing", landed);

    current()?.choose(planned.id);
    await waitFor(currentCalendar, (shown) => shown?.viewId === planned.id);
    // The month on screen follows the scroll, which has to be laid out first.
    await pause(600);
    const expectedDays = { "2027-01-04": ["Plan"], "2027-01-05": ["Paint"], "2027-01-06": ["Buy"] };
    const titles: Record<string, string[] | undefined> = {};
    // The last one picked is the day the next page is made on.
    for (const day of ["2027-01-04", "2027-01-06", "2027-01-05"]) {
      currentCalendar()?.pick(day);
      const shown = await waitFor(
        currentCalendar,
        (now) => now?.selected === day && !now.isLoading && now.listed.length > 0,
      );
      titles[day] = shown?.listed;
    }
    const january = currentCalendar();
    const days = Object.fromEntries(Object.keys(expectedDays).map((day) => [day, titles[day]]));
    check(
      "a calendar has the month's pages on their days",
      JSON.stringify(days) === JSON.stringify(expectedDays) &&
        JSON.stringify(Object.keys(january?.days ?? {})) === JSON.stringify(Object.keys(days)),
      { titles, days: january?.days },
    );
    january?.add();
    const onDay = await waitFor(
      async () =>
        (await core.store.query(queries.children(core.workspaceId, databaseId))).find(
          (row) => !before.has(row.id) && row.id !== inGroup?.id,
        ),
      (row) => row?.properties.Due === "2027-01-05",
    );
    check("a page made on a day has its date", onDay?.properties.Due === "2027-01-05", onDay);
    await pause(1_000);
    router.back();
    await pause(600);
    currentCalendar()?.step(1);
    const february = await waitFor(
      currentCalendar,
      (shown) => shown?.selected === "2027-02-01" && !shown.isLoading,
    );
    check("the next month opens on its first day", february?.selected === "2027-02-01", february);

    // The menu of a row in the tree, on Home.
    router.back();
    await pause(600);
    const page = async (title: string) =>
      (await ops.doc.create({ workspaceId: core.workspaceId, title })).id;
    const trip = await page("Probe trip");
    const target = await page("Probe target");
    const doc = async (id: string) => (await core.store.getDoc(id))?.document;
    const childrenOf = (id: string) => core.store.query(queries.children(core.workspaceId, id));
    const menuOf = async (id: string) => {
      const row = await waitFor(
        () => menus.get(id),
        (menu) => menu !== undefined,
      );
      row?.hold();
      return waitFor(
        () => menus.get(id),
        (menu) => (menu?.actions.length ?? 0) > 0,
      );
    };
    const menu = await menuOf(trip);
    const offered = ["open", "new-inside", "rename", "favorite", "move", "trash"];
    check(
      "a held row offers its actions",
      JSON.stringify(menu?.actions) === JSON.stringify(offered),
      menu?.actions,
    );

    menu?.run("new-inside");
    const nested = await waitFor(
      () => childrenOf(trip),
      (children) => children.length === 1,
    );
    check("a page is made inside", nested.length === 1, nested);
    await pause(1_000);
    router.back();
    await pause(600);

    // An empty page: one with something in it is asked about first, which only a finger answers.
    const scrap = await page("Probe scrap");
    (await menuOf(scrap))?.run("trash");
    const trashed = await waitFor(
      () => doc(scrap),
      (found) => Boolean(found?.deletedAt),
    );
    check("a page goes to the trash", Boolean(trashed?.deletedAt));
    (await waitFor(currentUndo, (found) => found !== null))?.();
    const restored = await waitFor(
      () => doc(scrap),
      (found) => found?.deletedAt === null,
    );
    check("Undo brings it back", restored?.deletedAt === null);
    await ops.doc.delete({ id: scrap });
    router.push("/trash");
    const bin = await waitFor(currentTrash, (found) => found?.ids.includes(scrap) ?? false);
    check("the Trash screen lists it", bin?.ids.includes(scrap) ?? false);
    bin?.restore(scrap);
    const again = await waitFor(
      () => doc(scrap),
      (found) => found?.deletedAt === null,
    );
    check("and restores it", again?.deletedAt === null);
    await pause(600);
    router.back();
    await pause(600);

    (await menuOf(trip))?.run("move");
    const picker = await waitFor(currentMovingPage, (found) => found?.pageId === trip);
    await pause(600);
    picker?.pick(target);
    const placed = await waitFor(
      () => doc(trip),
      (found) => found?.parentId === target,
    );
    check("a page moves to where it was put", placed?.parentId === target, placed?.parentId);
    await pause(600);

    if (mode === "long") {
      for (let start = 0; start < 5_000; start += 1_000) {
        await ops.database.writeRows({
          databaseId,
          rows: Array.from({ length: 1_000 }, (_, i) => ({
            title: `Row ${start + i}`,
            values: { Points: start + i },
          })),
        });
      }
      const time = async (name: string, run: () => Promise<unknown>) => {
        const started = performance.now();
        await run();
        timings[name] = Math.round((performance.now() - started) * 10) / 10;
      };
      const read =
        (config: object, offset = 0) =>
        () =>
          core.store.queryView({ databaseId, view: { config }, window: { offset, limit: 200 } });
      const byPoints = { sorts: [{ propertyId: points.id, direction: "desc" }] };
      await time("sorted, first rows (cold)", read(byPoints));
      await time("sorted, first rows", read(byPoints));
      await time("sorted, rows from 4000", read(byPoints, 4_000));
      await time("grouped", read({ groupBy: { propertyId: status.id } }));
      await time(
        "sorted by a formula (JavaScript over every row)",
        read({ sorts: [{ propertyId: twice.id, direction: "desc" }] }),
      );
    }
  } catch (error) {
    check("the probe ran to its end", false, error instanceof Error ? error.message : error);
  }
  const file = new File(Paths.document, "collection-probe.json");
  if (file.exists) file.delete();
  file.write(JSON.stringify({ ok: steps.every((step) => step.ok), steps, timings }, null, 2));
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The last value read, as soon as it passes or when time is up.
async function waitFor<T>(read: () => T | Promise<T>, passes: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 5_000;
  let value = await read();
  while (!passes(value) && Date.now() < deadline) {
    await pause(50);
    value = await read();
  }
  return value;
}

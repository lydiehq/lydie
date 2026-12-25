// Dev builds only: an end-to-end check of the collection screen inside the app, started from Home
// when the bundle is built with EXPO_PUBLIC_COLLECTION_PROBE=1. Home loads this file behind that
// check, so other bundles do not contain it. It makes a collection with three views, opens it and
// follows what the screen draws. The result goes to Documents/collection-probe.json, with how long
// a view of 5,000 rows takes when the setting is "long".
import { queries } from "@lydie/store";
import { File, Paths } from "expo-file-system";
import type { useRouter } from "expo-router";

import { rememberedView } from "./collection";
import type { CollectionProbeHooks } from "./collection-probe-hooks";
import type { Core } from "./core-host";

type Screen = Parameters<CollectionProbeHooks["screen"]>[0];
type List = Parameters<CollectionProbeHooks["list"]>[0];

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
  (globalThis as { __collectionProbe?: CollectionProbeHooks }).__collectionProbe = {
    screen: (shown) => {
      screen = shown;
    },
    list: (shown) => {
      list = shown;
    },
  };
  const current = () => screen;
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
    await ops.database.writeRows({
      databaseId,
      rows: [
        { title: "Paint", values: { Status: "Todo", Due: "2027-01-05", Points: 1 } },
        { title: "Plan", values: { Status: "Doing", Due: "2027-01-04", Points: 3 } },
        { title: "Buy", values: { Status: "Todo", Due: "2027-01-06", Points: 2 } },
      ],
    });
    const board = await ops.database.createView({
      databaseId,
      name: "Board",
      type: "board",
      config: {
        groupBy: { propertyId: status.id },
        sorts: [{ propertyId: twice.id, direction: "desc" }],
      },
    });
    const calendar = await ops.database.createView({
      databaseId,
      name: "Calendar",
      type: "calendar",
      config: { layout: { calendarPropertyId: due.id } },
    });

    router.push({ pathname: "/d/[id]", params: { id: databaseId } });
    await shows("the first view opens with its rows", table.id, ["Paint", "Plan", "Buy"]);

    current()?.choose(board.id);
    await shows("a grouped view, sorted by a formula", board.id, [
      "# Todo",
      "Buy",
      "Paint",
      "# Doing",
      "Plan",
    ]);
    const kept = await waitFor(
      () => rememberedView(core.store, databaseId),
      (viewId) => viewId === board.id,
    );
    check("the open view is remembered", kept === board.id, kept);

    current()?.choose(calendar.id);
    await shows("a calendar as a list, by date", calendar.id, ["Plan", "Paint", "Buy"]);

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

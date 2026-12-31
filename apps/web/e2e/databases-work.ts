// Counts the work a collection does, which is the same on any machine and at any load: React's commits
// and renders, the rows it adds, the cells that change, and the view statements sent to SQLite.
import type { Page } from "playwright";

import { installRenderCounter } from "./databases-perf-seed.ts";

export type Work = {
  commits: number;
  renders: number;
  rowsAdded: number;
  cellsChanged: number;
  viewQueries: number;
};

const GRID = "[data-testid=tab-view][data-focused] [role=grid]";

// Before the app loads: the counters sit on React's devtools hook and on what is posted to the workers.
export async function installWorkCounter(page: Page): Promise<void> {
  await page.addInitScript(installRenderCounter);
  await page.addInitScript(() => {
    const w = window as any;
    const work = { on: false, last: 0, commits: 0, rowsAdded: 0, viewQueries: 0 };
    const cells = new Set<Element>();
    w.__work = Object.assign(work, { cells });
    const hook = w.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const onCommit = hook.onCommitFiberRoot;
    hook.onCommitFiberRoot = (...args: unknown[]) => {
      work.last = performance.now();
      if (work.on) work.commits++;
      onCommit.apply(hook, args);
    };
    const look = (value: unknown, depth: number) => {
      if (typeof value === "string") {
        if (!/^\s*(SELECT|WITH)\b/.test(value)) return;
        work.last = performance.now();
        // How a view's compiled statement begins (packages/store/src/views.ts).
        if (work.on && /^\s*WITH f AS\b/.test(value)) work.viewQueries++;
      } else if (typeof value === "object" && value && depth < 8 && !ArrayBuffer.isView(value)) {
        for (const part of Object.values(value).slice(0, 20)) look(part, depth + 1);
      }
    };
    for (const { prototype } of [Worker, MessagePort]) {
      const post = prototype.postMessage as (...args: unknown[]) => void;
      prototype.postMessage = function (this: unknown, ...args: unknown[]) {
        look(args[0], 0);
        post.apply(this, args);
      };
    }
    new MutationObserver((records) => {
      if (!work.on) return;
      for (const { target, addedNodes } of records) {
        const el = target instanceof Element ? target : target.parentElement;
        const cell = el?.closest("[role=gridcell]");
        if (cell) cells.add(cell);
        for (const node of addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches("[data-row-id]")) work.rowsAdded++;
          work.rowsAdded += node.querySelectorAll("[data-row-id]").length;
        }
      }
    }).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  });
}

// What is done and asked for has come to rest: a query on its way back can take longer on a busy
// machine, so an action first waits for its own outcome.
const settled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const from = performance.now();
        const look = () => {
          const { last } = (window as any).__work;
          if (performance.now() - Math.max(from, last) > 250) resolve();
          else setTimeout(look, 25);
        };
        look();
      }),
  );

export async function workOf(page: Page, action: () => Promise<unknown>): Promise<Work> {
  await settled(page);
  await page.evaluate(() => {
    const { __work: work, __renders: renders } = window as any;
    Object.assign(work, { commits: 0, rowsAdded: 0, viewQueries: 0 });
    work.cells.clear();
    for (const role of Object.keys(renders.counts)) delete renders.counts[role];
    work.on = renders.on = true;
  });
  await action();
  await settled(page);
  return page.evaluate(() => {
    const { __work: work, __renders: renders } = window as any;
    work.on = renders.on = false;
    return {
      commits: work.commits,
      renders: Object.values<number>(renders.counts).reduce((a, b) => a + b, 0),
      rowsAdded: work.rowsAdded,
      cellsChanged: work.cells.size,
      viewQueries: work.viewQueries,
    };
  });
}

// A collection of `rows` pages with a column of most types; returns its ids. Not an undo step.
export async function seedWork(page: Page, rows: number) {
  return page.evaluate(async (rows) => {
    const { host } = (window as any).__lydie;
    const { backend } = host;
    const { workspaceId } = backend.info;
    const quiet = { history: false };
    const ids = { database: "", view: "", number: "", select: "" };
    const targets: string[] = [];
    await backend.transaction(
      "Seed",
      async (ops: any) => {
        const other = await ops.database.create({ workspaceId, title: "Projects" });
        const made = await ops.database.create({ workspaceId, title: "Counted" });
        ids.database = made.database.id;
        ids.view = made.views[0].id;
        for (let i = 0; i < 50; i++) {
          const page = { workspaceId, parentId: other.database.id, title: `Project ${i}` };
          targets.push((await ops.doc.create(page)).id);
        }
        const options = ["a", "b", "c", "d"].map((name) => ({ name }));
        const relation = { databaseId: other.database.id, twoWay: false };
        for (const [type, config] of [
          ["number", {}],
          ["text", {}],
          ["select", { options }],
          ["checkbox", {}],
          ["date", {}],
          ["createdTime", {}],
          ["relation", { relation }],
        ] as const) {
          const property = { databaseId: ids.database, name: type, key: type, type, config };
          const { id } = await ops.database.addProperty(property);
          if (type === "number" || type === "select") ids[type] = id;
        }
      },
      quiet,
    );
    for (let start = 0; start < rows; start += 500) {
      await backend.transaction(
        "Seed rows",
        async (ops: any) => {
          for (let i = start; i < Math.min(rows, start + 500); i++) {
            const properties = {
              number: i,
              text: `text ${i}`,
              // Groups of different sizes, so each filter changes the number of rows.
              select: i % 10 < 4 ? "a" : i % 10 < 7 ? "b" : i % 10 < 9 ? "c" : "d",
              checkbox: i % 2 === 0,
              date: `2026-01-${10 + (i % 20)}`,
              relation: [targets[i % targets.length]],
            };
            await ops.doc.create({
              workspaceId,
              parentId: ids.database,
              title: `Row ${i}`,
              properties,
            });
          }
        },
        quiet,
      );
    }
    return ids;
  }, rows);
}

export const scrollBy = (page: Page, top: number) =>
  page.locator(GRID).evaluate((grid, top) => {
    grid.closest("[data-scroll-root]")!.scrollTop += top;
  }, top);

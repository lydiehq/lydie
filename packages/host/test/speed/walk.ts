// What a person does in the app, over the drivers and the ports the native app gives them.
import {
  collectionContract,
  commentsContract,
  commentsScreen,
  homeContract,
  homeScreen,
  movePageContract,
  movePageScreen,
  pageHeadContract,
  pageHeadScreen,
  pageMenuContract,
  pageMenuScreen,
  searchContract,
  searchScreen,
  serveScreen,
  trashContract,
  trashScreen,
} from "@lydie/contract/screens";
import type { Screen, ScreenContract } from "@lydie/contract/screens";
import { assignedTo, queries, saidTo } from "@lydie/store";
import type { Store, StoreQuery } from "@lydie/store";
import type { z } from "zod";

import type { Statement } from "../../../store/test/native.ts";
import { clock } from "../../src/clock.ts";
import { openCollection } from "../../src/collection.ts";
import { assembleCore } from "../../src/core-host.ts";
import type { Core } from "../../src/core-host.ts";
import { openLocalWorkspace } from "../../src/local-workspace.ts";
import { pagePorts, searchPorts, settable } from "../../src/page-ports.ts";
import { preparePage } from "../../src/prepare-page.ts";
import { createMeter, pause } from "./measure.ts";
import type { Clock, Results, Work } from "./measure.ts";
import { ME, TEAM, WORKSPACE } from "./seeded.ts";
import type { Seeded } from "./seeded.ts";
import type { Put } from "./server.ts";

const TODAY = "2026-06-15";
const names = new Map(["ana", "ben", "chen", "dara", "eli"].map((user) => [user, user]));
const DEADLINE_MS = 20_000;

type Phased = { phase: string };
type Served<S, A> = {
  readonly state: S;
  // Resolves as soon as the State is one that `test` accepts.
  until(test: (state: S) => boolean): Promise<void>;
  // An action, and the State it leads to.
  act(action: A, test: (state: S) => boolean): Promise<void>;
  close(): void;
};

function serve<S extends Phased, A extends z.ZodType, E>(
  contract: ScreenContract<z.ZodType, A, z.ZodType>,
  screen: Screen<S, z.output<A>, E>,
): Served<S, z.input<A>> {
  let look = () => {};
  const host = serveScreen(contract, screen, () => look());
  const until = (test: (state: S) => boolean) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(`${contract.name} never came: ${JSON.stringify(screen.state).slice(-400)}`),
          ),
        DEADLINE_MS,
      );
      look = () => {
        try {
          if (!test(screen.state)) return;
        } catch (error) {
          reject(error as Error);
        }
        look = () => {};
        clearTimeout(timer);
        resolve();
      };
      look();
    });
  return {
    get state() {
      return screen.state;
    },
    until,
    act(action, test) {
      host.receive(JSON.stringify({ type: "dispatch", action }));
      return until(test);
    },
    close: () => host.close(),
  };
}

const isRead = (state: Phased & { message?: string | null }) => {
  if (state.phase === "failed" || state.phase === "gone")
    throw new Error(`A screen is ${state.phase}: ${state.message}`);
  return state.phase !== "loading" && state.phase !== "syncing";
};

// As apps/ios/js/phone/screens.ts puts them together for a hosted workspace.
function screensOf(core: Core) {
  const ports = {
    ...pagePorts(core, () => ({ me: ME, api: null })),
    hosted: true,
    report: (what: string, error: unknown) => {
      throw new Error(what, { cause: error });
    },
  };
  const webUrl = "https://example.com";
  const menus = { hosted: true, reads: ports.reads, webUrl };
  const context = settable({ me: ME, today: TODAY, names, canEdit: true, hosted: true });
  const values = { ...ports, views: core.live, context };
  return {
    home: () =>
      serve(
        homeContract,
        homeScreen({
          ...ports,
          menus,
          context: settable({ me: ME, canSwitch: true, unread: 0, sync: null }),
        }),
      ),
    pageHead(id: string) {
      preparePage(core, id);
      return serve(pageHeadContract, pageHeadScreen(id, values));
    },
    pageMenu: (id: string) => serve(pageMenuContract, pageMenuScreen(id, { ...ports, webUrl })),
    movePage: (id: string) =>
      serve(movePageContract, movePageScreen(id, { ...ports, ...searchPorts(core) })),
    search: () =>
      serve(searchContract, searchScreen({ ...ports, ...searchPorts(core), menus, prefetch() {} })),
    trash: () => serve(trashContract, trashScreen({ ...ports, dayText: clock.dayText })),
    comments: (page: string) =>
      serve(
        commentsContract,
        commentsScreen(
          { page },
          {
            ...ports,
            ...clock,
            context: settable({ me: ME, names }),
            view: { ...settable({ draft: null, current: null, unplaced: [] }), set() {} },
          },
        ),
      ),
    collection: (id: string) => serve(collectionContract, openCollection(core, id, context, menus)),
  };
}

// Every query a screen or the phone's inbox asks, by its name.
export function screenQueries(seeded: Seeded, size: { recent: string[] }): StoreQuery<unknown>[] {
  const { tasks, notes, rows, folders, deep, discussed, hub } = seeded;
  return [
    queries.firstChildren(WORKSPACE, null, { limit: 31, space: { privateOf: ME } }),
    {
      ...queries.firstChildren(WORKSPACE, null, { limit: 31, space: { sharedWith: ME } }),
      name: "firstChildren shared",
    },
    {
      ...queries.firstChildren(WORKSPACE, null, { limit: 31, space: { teamspaceId: TEAM } }),
      name: "firstChildren teamspace",
    },
    {
      ...queries.firstChildren(WORKSPACE, folders[3]!, { limit: 31 }),
      name: "firstChildren of a page",
    },
    queries.documentsById(size.recent),
    queries.recent(WORKSPACE, { limit: 16 }),
    queries.paths([deep, notes[7]!, rows[3]!]),
    queries.favorites(WORKSPACE),
    queries.databases(WORKSPACE),
    queries.database(tasks),
    queries.databaseProperties(tasks),
    queries.databaseViews(tasks),
    queries.databaseTemplates(tasks),
    queries.getDoc(notes[9]!, { includeBody: false }),
    { ...queries.getDoc(notes[9]!), name: "getDoc with its text" },
    queries.myAccess(notes[9]!),
    queries.accessOf(notes.slice(0, 50)),
    queries.workspace(WORKSPACE),
    queries.workspaceMembers(WORKSPACE),
    queries.teamspaces(WORKSPACE),
    queries.teamspaceMemberships(WORKSPACE, ME),
    queries.threads(discussed),
    queries.outgoingLinks(notes[9]!),
    queries.backlinks(hub, { limit: 51 }),
    { ...queries.backlinks(hub), name: "backlinks, all" },
    saidTo(WORKSPACE, ME, { limit: 50 }),
    assignedTo(WORKSPACE, ME),
  ] as StoreQuery<unknown>[];
}

export type Seen = Map<string, Statement>;

// What the walk needs of where it runs.
export type Device = {
  clock: Clock;
  // A workspace of its own each time, whose every statement is told.
  open(heard: (statement: Statement) => void): Promise<Store>;
  // Throws when a read does not see what was written.
  checkReaders?(store: Store): Promise<void>;
  // Without it, sync is not measured.
  syncFrom?(store: Store): Promise<{
    batch(puts: readonly Put[]): () => Promise<void>;
    close(): Promise<void>;
  }>;
};

type Options = {
  device: Device;
  seeded: Seeded;
  results: Results;
  // One of each statement that ran, for its plan.
  seen: Seen;
  samples: number;
  only: string;
  // Prints what the measures with this in their name spend their time on.
  show: string | undefined;
};

function print(name: string, { ms, settledMs }: Work, statements: readonly Statement[]) {
  console.log(`\n${name}: ${ms.toFixed(1)} ms, settled ${settledMs.toFixed(1)}`);
  for (const each of [...statements].sort((a, b) => b.ms - a.ms).slice(0, 10))
    console.log(
      `${each.ms.toFixed(1).padStart(7)} ms ${String(each.rows).padStart(5)} rows  ${each.sql.replace(/\s+/g, " ").trim().slice(0, 240)}`,
    );
}

export async function walk(options: Options): Promise<void> {
  const { device, seeded, results, seen, samples, only, show: shown } = options;
  const { tasks, views, properties, notes, rows, folders, deep, discussed } = seeded;
  const { clock } = device;
  const meter = createMeter(clock);
  const wants = (part: string) => part.includes(only) || only.includes(part);

  const measure = async (name: string, run: () => unknown) => {
    const work = await meter.work(run).catch((error: unknown) => {
      throw new Error(`In "${name}"`, { cause: error });
    });
    for (const statement of meter.statements)
      if (!seen.has(statement.sql)) seen.set(statement.sql, statement);
    results.add(name, work);
    if (shown !== undefined && name.includes(shown)) print(name, work, meter.statements);
  };

  for (let sample = 0; sample < samples; sample++) {
    let store!: Store;
    let core!: Core;
    let screens!: ReturnType<typeof screensOf>;
    let home!: ReturnType<ReturnType<typeof screensOf>["home"]>;
    await measure("open: the workspace, to Home", async () => {
      store = await device.open(meter.heard);
      core = await assembleCore(await openLocalWorkspace(store), null);
      screens = screensOf(core);
      home = screens.home();
      await home.until((state) => state.phase === "ready");
    });
    const { live, runtime } = core;
    const { ops } = runtime;

    if (wants("query")) {
      const recent = notes.slice(100, 116);
      for (const query of screenQueries(seeded, { recent })) {
        await measure(`query, cold: ${query.name}`, () => store.query(query));
        await measure(`query, warm: ${query.name}`, () => store.query(query));
      }
    }

    if (wants("screen")) {
      const show = async <S extends Phased, A>(
        name: string,
        open: () => Served<S, A>,
        test: (state: S) => boolean = isRead,
      ) => {
        for (const how of ["cold", "warm"]) {
          let screen!: Served<S, A>;
          await measure(`screen, ${how}: ${name}`, async () => {
            screen = open();
            await screen.until(test);
          });
          screen.close();
        }
      };
      await show("Home again", screens.home);
      await measure("screen: Home, a page opened up", () =>
        home.act({ type: "togglePage", page: folders[7]! }, ({ sections }) =>
          sections.some(({ entries }) =>
            entries.some((e) => e.kind === "page" && e.id === folders[8]),
          ),
        ),
      );
      const count = () => home.state.sections.reduce((sum, { entries }) => sum + entries.length, 0);
      const more = home.state.sections
        .flatMap(({ entries }) => entries)
        .find((e) => e.kind === "more");
      if (more) {
        const before = count();
        await measure("screen: Home, 100 more pages", () =>
          home.act({ type: "showMore", entry: more.id }, () => count() > before),
        );
      }
      await show("page, deep in the tree", () => screens.pageHead(deep));
      await show("page of a collection", () => screens.pageHead(rows[20 + sample]!));
      await show("page menu", () => screens.pageMenu(notes[60 + sample]!));
      await show("move page", () => screens.movePage(notes[70 + sample]!));
      await show("comments", () => screens.comments(discussed));
      await show("trash", screens.trash);

      type Collection = ReturnType<typeof screens.collection>;
      let collection!: Collection;
      const hasRows = (viewId: string) => (state: Collection["state"]) =>
        state.phase === "ready" &&
        state.view === viewId &&
        "phase" in state.body &&
        state.body.phase !== "loading" &&
        (state.body.kind !== "board" ||
          state.body.columns.slice(0, 2).every((column) => column.phase === "ready"));
      await measure("view: table, sorted", () => {
        collection = screens.collection(tasks);
        return collection.until(hasRows(views.table!));
      });
      for (const start of [rows.length / 10, rows.length / 2])
        await measure("view: table, scrolled", () =>
          collection.act(
            { type: "showItems", start, end: start + 15 },
            ({ body }) => body.kind === "table" && body.rows.some((r) => r.position === start + 5),
          ),
        );
      await measure("view: table, searched", () =>
        collection.act(
          { type: "search", text: "garden" },
          ({ body }) =>
            body.kind === "table" && body.phase !== "loading" && body.total < rows.length / 2,
        ),
      );
      await collection.act({ type: "search", text: "" }, () => true);
      for (const [name, view] of [
        ["filtered, sorted, grouped", views.mine!],
        ["list by tag", views.byTag!],
        ["board", views.board!],
        ["calendar", views.calendar!],
      ] as const)
        await measure(`view: ${name}`, () =>
          collection.act({ type: "openView", view }, hasRows(view)),
        );
      collection.close();
    }

    if (wants("search")) {
      const search = screens.search();
      await search.until(isRead);
      const type = async (name: string, text: string) => {
        for (let end = 1; end <= text.length; end++) {
          const typed = text.slice(0, end);
          await measure(`search: ${end === 1 ? "first letter" : name}`, () =>
            search.act({ type: "search", text: typed }, (state) => {
              return state.text === typed.trim() && isRead(state);
            }),
          );
        }
        await search.act({ type: "search", text: "" }, (state) => state.text === "");
      };
      await type("a common word", "garden");
      await type("two words", "roadmap review");
      await type("a word nobody wrote", "qzxgardn");
      // As a person does: the next letter comes whether or not the last one was answered, and an answer that
      // nobody waits for any more is still worked out. Told is the wait after the last letter.
      const word = "draft";
      await measure("search: a word typed at speed, after its last letter", async () => {
        for (let end = 1; end < word.length; end++) {
          void search.act({ type: "search", text: word.slice(0, end) }, () => true);
          await pause(clock, clock.letterMs);
        }
        const asked = performance.now();
        await search.act(
          { type: "search", text: word },
          (state) => state.text === word && isRead(state),
        );
        return performance.now() - asked;
      });
      search.close();
    }

    if (wants("operation")) {
      // What stays under a page on the phone: Home, the collection, the page.
      const collection = screens.collection(tasks);
      await collection.until(isRead);
      await collection.act(
        { type: "openView", view: views.table! },
        ({ body }) => body.kind === "table" && body.phase === "ready",
      );
      // The view it was left in is read for a second more (`VIEW_LINGER_MS` of the store's live cache).
      await pause(clock, 1_100);
      const row = rows[Math.floor(rows.length / 3) + sample]!;
      const page = screens.pageHead(row);
      await page.until(isRead);
      const note = notes[Math.floor(notes.length / 3) + 50 + sample]!;
      const does = (name: string, run: () => Promise<unknown>) =>
        measure(`operation: ${name}`, run);
      const undo = (what: string) => does(`undo ${what}`, () => runtime.history.undo());
      for (let i = 0; i < 3; i++) {
        const top = await store.query(queries.firstChildren(WORKSPACE, null, { limit: 1 }));
        await does("make a page", () =>
          ops.doc.create({ workspaceId: WORKSPACE, title: "Untitled", beforeId: top[0]!.id }),
        );
        await undo("making a page");
        await does("rename a page", () => ops.doc.rename({ id: note, title: `Renamed ${i}` }));
        await undo("a rename");
        await does("rename a page of a collection", () =>
          ops.doc.rename({ id: row, title: `Row ${i}` }),
        );
        await does("move a page", () =>
          ops.doc.move({ id: note, parentId: folders[(i % 2) + 2]! }),
        );
        await undo("a move");
        await does("set a value", () =>
          ops.database.setValues({
            databaseId: tasks,
            rowIds: [row],
            set: { [properties.priority!]: 5 + i },
          }),
        );
        await undo("a value");
        await does("make a page of a collection", () =>
          ops.database.createRow({ databaseId: tasks, title: "New row" }),
        );
        await does("comment", () =>
          ops.thread.create({ documentId: note, kind: "comment", body: "See this" }),
        );
        await does("save a text", () =>
          ops.doc.updateBody({ id: note, markdown: `Text ${i}\n\nSee [[Hub]].\n` }),
        );
        await does("move to the trash", () => ops.doc.delete({ id: note }));
        await undo("a move to the trash");
      }
      await device.checkReaders?.(store);
      page.close();
      collection.close();
    }

    if (wants("sync") && device.syncFrom) {
      const server = await device.syncFrom(store);
      const half = <T>(list: readonly T[]) => list.slice(Math.floor(list.length / 2));
      const changed = [...half(rows).slice(0, 300), ...half(notes)].slice(0, 500);
      const stored = await store.db.getAll<{ id: string; data: string }>(
        "SELECT id, data FROM ps_data__documents WHERE id IN (SELECT value FROM json_each(?))",
        [JSON.stringify(changed)],
      );
      const batch = (title: string, some: typeof stored) =>
        server.batch(
          some.map(({ id, data }) => {
            const row = JSON.parse(data) as Record<string, unknown>;
            return { id, data: { ...row, title: `${title} ${String(row.title)}` } };
          }),
        );
      await batch("Early", stored.slice(0, 1))();
      const before = await store.db.get<{ n: number }>("SELECT count(*) AS n FROM documents");
      const send = batch("Synced", stored);
      await measure(`sync: ${stored.length} changes while Home is open`, send);
      const after = await store.db.get<{ n: number }>("SELECT count(*) AS n FROM documents");
      if (after.n !== before.n) throw new Error(`Sync left ${after.n} pages of ${before.n}`);
      await server.close();
    }

    home.close();
    live.close();
    await core.close();
  }
}

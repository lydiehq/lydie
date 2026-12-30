// The screens' drivers over a real store and runtime, for the recordings. Ids and the clock
// are counted, so that a script records the same every time.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { operations } from "@lydie/contract";
import type { LydieEvent, Operations, SearchHit } from "@lydie/contract";
import type { ViewParams } from "@lydie/contract/collection";
import {
  collectionScreen,
  collectionViewsScreen,
  commentsScreen,
  createInbox,
  createPageTree,
  createViewChoices,
  editPropertyScreen,
  homeScreen,
  inboxScreen,
  moveCardScreen,
  movePageScreen,
  pageHeadScreen,
  pageMenuScreen,
  pagePropertiesScreen,
  rememberedView,
  rowActionsScreen,
  searchScreen,
  trashScreen,
  viewOptionsScreen,
} from "@lydie/contract/screens";
import type {
  CollectionContext,
  CommentsOpen,
  CommentsView,
  EditPropertyOpen,
  FindPorts,
  Gate,
  Harness,
  HomeContext,
  InboxContext,
  Layouts,
  LiveEntry,
  LiveRows,
  MoveCardOpen,
  OpenQuery,
  PagePorts,
  PageReads,
  PageTreeOptions,
  Script,
  ViewOptionsOpen,
  Writer,
} from "@lydie/contract/screens";
import { coreHandlers, createRuntime } from "@lydie/runtime";
import type { Events, ExecuteOptions, Runtime } from "@lydie/runtime";
import {
  assignedTo,
  liveDefinition,
  pageReads,
  queries,
  queryDefinition,
  saidTo,
} from "@lydie/store";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { openAccountScreen } from "./account-harness.ts";
import { WORKSPACE } from "./written.ts";

export const NOW = new Date("2027-01-05T12:00:00.000Z");
const PATIENCE_MS = 15_000;

const handled = Object.fromEntries(
  Object.entries(operations).filter(([id]) => id in coreHandlers),
) as unknown as Operations;

const counted = (block: string) => {
  let count = 0;
  return () => `00000000-0000-7000-${block}-${(++count).toString(16).padStart(12, "0")}`;
};

function filled(value: unknown, n: number): unknown {
  if (typeof value === "string")
    return value.replaceAll("{nnnn}", String(n).padStart(4, "0")).replaceAll("{n}", String(n));
  if (Array.isArray(value)) return value.map((each) => filled(each, n));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [filled(key, n) as string, filled(each, n)]),
  );
}

type Watched = { live: OpenQuery<unknown>; again: () => OpenQuery<unknown>; gate: Gate };

const pause = () => new Promise((resolve) => setTimeout(resolve, 1));

// What a query answers, or why it cannot.
async function answered(live: OpenQuery<unknown>): Promise<string> {
  const deadline = Date.now() + PATIENCE_MS;
  while (live.state.isLoading) {
    if (Date.now() > deadline) throw new Error("A query did not answer");
    await pause();
  }
  return live.state.error?.message ?? JSON.stringify(live.state.data);
}

// What random play (fuzz/) looks at besides the State.
export type Watch = {
  // Questions to the store, and what was asked to be written or of the server, so far.
  asked: number;
  attempts: number;
  // Of those, the ones that were refused, each as it was said.
  refusals: string[];
  // Timers and subscriptions the screen has, and those of the tree under it, until `leaveTree`.
  held(): number;
  leaveTree(): void;
  context(): Record<string, unknown>;
  rows(sql: string): Promise<Record<string, unknown>[]>;
  // The screen again, over the same store.
  again(): Promise<Harness["screen"]>;
};

// What the world of a recording is made of, for a UI that brings the driver's ports itself (apps/web/e2e/screens).
export type World = {
  store: Store;
  runtime: Runtime<Operations>;
  events: {
    port: Events;
    subscribe(listener: (events: readonly LydieEvent[]) => void): () => void;
  };
  gated<T>(gate: Gate, run: () => Promise<T>): Promise<T>;
  // Null: open. Its error: what is asked fails with it; without one it waits.
  gate(gate: Gate): { error: Error | null } | null;
};

export async function openHarness(
  script: Omit<Script, "steps">,
): Promise<Harness & { watch: Watch; world: World }> {
  const dir = mkdtempSync(join(tmpdir(), "lydie-screens-"));
  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const uuid = counted("9000");
  const about = script.context as { me: string | null; hosted: boolean; webUrl?: string };
  const told = new Set<(events: readonly LydieEvent[]) => void>();
  const events: World["events"] = {
    port: {
      async publish(all) {
        for (const listener of [...told]) listener(all);
      },
    },
    subscribe(listener) {
      told.add(listener);
      return () => told.delete(listener);
    },
  };
  const runtime = createRuntime<Operations>({
    ...store.ports,
    events: events.port,
    registry: handled,
    actor: { type: "user", id: about.hosted ? (about.me ?? "local") : "local" },
    ids: { uuid },
    clock: { now: () => NOW },
  });
  const execute = (
    operation: string,
    input: unknown,
    options?: ExecuteOptions,
  ): Promise<unknown> =>
    operation === "sync"
      ? synced(input as Synced)
      : runtime.execute(operation as "doc.create", input as never, options);
  // A row as sync brings it.
  type Synced = { table: string; id: string; set: Record<string, string | number | null> };
  async function synced({ table, id, set }: Synced) {
    const columns = Object.keys(set);
    const values = Object.values(set);
    const known = await store.db.getOptional(`SELECT id FROM ${table} WHERE id = ?`, [id]);
    if (known)
      await store.db.execute(
        `UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`,
        [...values, id],
      );
    else
      await store.db.execute(
        `INSERT INTO ${table} (id, ${columns.join(", ")}) VALUES (?, ${columns.map(() => "?").join(", ")})`,
        [id, ...values],
      );
  }
  // In one step, which is many times faster.
  await runtime.transaction("Seed", async (ops) => {
    for (const { operation, input, repeat = 1 } of script.seed) {
      if (operation === "sync") continue;
      const [area, name] = operation.split(".") as ["doc", "create"];
      for (let n = 1; n <= repeat; n++) await ops[area][name](filled(input, n) as never);
    }
  });

  for (const { operation, input } of script.seed)
    if (operation === "sync") await execute(operation, input);

  const watched = new Map<string, Watched>();
  // By subscription and not by listener: one can follow several queries.
  const listeners = new Set<{ tell: () => void }>();
  const seen = { asked: 0, attempts: 0, refusals: [] as string[] };
  let reading = 0;
  const gates = new Map<Gate, { error: Error | null; known: Map<string, LiveRows<unknown>> }>();
  const closing: (() => void)[] = [];
  let release = () => {};
  let opened = Promise.resolve();
  let running = 0;
  let waiting = 0;

  function entry<T>(key: string, gate: Gate, again: () => OpenQuery<T>): LiveEntry<LiveRows<T>> {
    let found = watched.get(key);
    if (!found) {
      seen.asked++;
      watched.set(key, (found = { live: again(), again, gate }));
    }
    const { live } = found;
    return {
      getSnapshot() {
        const shut = gates.get(gate);
        if (!shut) return live.state as LiveRows<T>;
        let known = shut.known.get(key);
        if (!known) {
          known = { data: [], isLoading: shut.error === null, error: shut.error ?? undefined };
          shut.known.set(key, known);
        }
        return known as LiveRows<T>;
      },
      subscribe(listener) {
        const tell = () => {
          if (!gates.has(gate)) listener();
        };
        const off = live.subscribe(tell);
        const own = { tell: listener };
        listeners.add(own);
        return () => {
          off();
          listeners.delete(own);
        };
      },
    };
  }

  // Does something of the screen's when its gate lets it.
  async function gated<T>(gate: Gate, run: () => Promise<T>): Promise<T> {
    if (gate === "writes" || gate === "server") {
      seen.attempts++;
      return passed(gate, run).catch((error: unknown) => {
        seen.refusals.push(error instanceof Error ? error.message : String(error));
        throw error;
      });
    }
    seen.asked++;
    return passed(gate, run);
  }
  async function passed<T>(gate: Gate, run: () => Promise<T>): Promise<T> {
    const shut = gates.get(gate);
    if (shut?.error) throw shut.error;
    if (shut) {
      waiting++;
      await opened;
      waiting--;
    }
    return tracked(run);
  }
  // `quiet` waits for it.
  async function tracked<T>(run: () => Promise<T>): Promise<T> {
    running++;
    try {
      return await run();
    } finally {
      running--;
    }
  }
  const { layouts } = store;
  const layoutsHere: Layouts = {
    layouts: {
      load: (id) => tracked(() => layouts.load(id)),
      save: (id, value) => tracked(() => layouts.save(id, value)),
      remove: (id) => tracked(() => layouts.remove(id)),
    },
  };
  const writer = {
    execute: (id: string, input: unknown, options?: ExecuteOptions) =>
      gated(id === "trash.list" ? "pages" : "writes", () => execute(id, input, options)),
    transaction: (label: string, run: never, options?: ExecuteOptions) =>
      gated("writes", () => runtime.transaction(label, run, options)),
    history: {
      undo: (scope?: string, step?: string) =>
        gated("writes", () => runtime.history.undo(scope, step)),
    },
  } as unknown as Writer;

  let context = script.context;
  const contextListeners = new Set<() => void>();
  // The harness's own.
  const followingView = new Set<() => void>();
  // The same object while the context is.
  function contextAs<T>(make: (from: Record<string, unknown>) => T): LiveEntry<T> {
    let of = context;
    let now = make(of);
    return {
      getSnapshot() {
        if (of !== context) now = make((of = context));
        return now;
      },
      subscribe(listener) {
        contextListeners.add(listener);
        return () => contextListeners.delete(listener);
      },
    };
  }
  let clock = 0;
  const timers = new Set<{ at: number; then: () => void }>();
  const wait = (ms: number, then: () => void) => {
    const timer = { at: clock + ms, then };
    timers.add(timer);
    return () => void timers.delete(timer);
  };
  const newId = counted("a000");

  const stored = pageReads(store, WORKSPACE);
  const reads: PageReads = {
    live(name, ask) {
      const read = entry(`${name} ${JSON.stringify(ask)}`, "pages", () => stored.live(name, ask));
      let isOpen = true;
      reading++;
      return {
        get state() {
          return read.getSnapshot();
        },
        subscribe: read.subscribe,
        close() {
          if (isOpen) reading--;
          isOpen = false;
        },
      };
    },
    once: (name, ask) => gated("pages", () => stored.once(name, ask)),
  };

  const setContext = (next: Record<string, unknown>) => {
    context = { ...context, ...next };
    for (const listener of [...contextListeners, ...followingView]) listener();
  };

  const menus = { hosted: about.hosted, reads, webUrl: about.webUrl ?? null };

  // One for the screen and the sheets over it (`arrange`).
  const choices = createViewChoices(layoutsHere);

  const open = async (): Promise<Harness["screen"]> =>
    openAccountScreen({
      script,
      gated,
      now: () => context,
      set: setContext,
      context: contextAs,
    }) ?? (await openScreen());
  const screen = await open();
  async function openScreen(): Promise<Harness["screen"]> {
    const { open, screen: name } = script;
    if (name === "collection")
      return collectionScreen(open, {
        definition: (id) =>
          entry(`definition ${id}`, "definition", () => liveDefinition(store, id)),
        templates: (id) =>
          entry(`templates ${id}`, "definition", () => store.live(queries.databaseTemplates(id))),
        views: {
          view: (params) => entry(JSON.stringify(params), "pages", () => store.liveView(params)),
        },
        context: contextAs(collectionContext),
        choices,
        writer,
        prefetch() {},
        newId,
        wait,
        menus,
      });

    const sheet = () => ({
      definition: (id: string) =>
        entry(`definition ${id}`, "definition" as const, () => liveDefinition(store, id)),
      views: {
        view: (params: ViewParams) =>
          entry(JSON.stringify(params), "pages" as const, () => store.liveView(params)),
      },
      context: contextAs(collectionContext),
      choices,
      writer,
      reads,
    });
    if (name === "collectionViews") return collectionViewsScreen(open, sheet());
    if (name === "viewOptions")
      return viewOptionsScreen(JSON.parse(open) as ViewOptionsOpen, sheet());
    if (name === "moveCard") return moveCardScreen(JSON.parse(open) as MoveCardOpen, sheet());

    const kept = (script.kept ?? {}) as PageTreeOptions;
    const tree = createPageTree(reads, { ...kept, onOpenedChange() {} });
    if (about.me !== null) tree.signedInAs(about.me);
    closing.push(() => tree.close());
    // It opens over Home, which is there by then. Search can come first.
    if (name === "movePage") while (tree.getSnapshot().isLoading) await pause();
    const answers = (script.server?.search ?? {}) as Record<string, SearchHit[]>;
    const { hosted } = about;
    const ports: PagePorts = {
      workspaceId: WORKSPACE,
      hosted,
      me: () => about.me,
      reads,
      writer,
      tree,
      keptView: (id) => rememberedView(layoutsHere, id),
      sendToSection: hosted ? () => gated("server", async () => {}) : null,
      newId,
      wait,
      report() {},
    };
    const values = () => ({
      ...ports,
      views: {
        view: (params: ViewParams) =>
          entry(JSON.stringify(params), "pages" as const, () => store.liveView(params)),
      },
      context: contextAs((from) => {
        const {
          me,
          today,
          names: known,
        } = from as {
          me: string | null;
          today: string;
          names: Record<string, string>;
        };
        return { me: me ?? "local", today, names: inOrder(known) };
      }),
    });
    const find: Pick<FindPorts, "search" | "searchHere" | "searchThere"> = {
      search: (text, limit) => gated("pages", () => store.search(WORKSPACE, text, { limit })),
      searchHere: null,
      searchThere: hosted ? (text) => gated("server", async () => answers[text] ?? []) : null,
    };
    switch (name) {
      case "inbox": {
        const following = <T>(key: string, again: () => OpenQuery<T>): OpenQuery<T> => {
          const read = entry(key, "pages", again);
          return {
            get state() {
              return read.getSnapshot();
            },
            subscribe: read.subscribe,
            close() {},
          };
        };
        const news = createInbox({
          said: () => following("said", () => store.live(saidTo(WORKSPACE, "u1", { limit: 200 }))),
          assigned: () => following("assigned", () => store.live(assignedTo(WORKSPACE, "u1"))),
          layouts: {
            load: (id) => gated("pages", () => store.layouts.load(id)),
            save: (id, value) => store.layouts.save(id, value),
          },
          workspaceId: WORKSPACE,
          userId: "u1",
          status: {
            get: () => ({ awaitingFirstSync: Boolean(context.awaitingFirstSync) }),
            subscribe(listener) {
              const tell = () =>
                listener({ awaitingFirstSync: Boolean(context.awaitingFirstSync) });
              contextListeners.add(tell);
              return () => contextListeners.delete(tell);
            },
          },
        });
        return inboxScreen({
          ...clockPorts,
          inbox: hosted ? news : null,
          context: contextAs((from) => ({
            ...(from as Pick<InboxContext, "me" | "notifications">),
            names: inOrder(from.names as Record<string, string>),
          })),
        });
      }
      case "comments": {
        const given = () =>
          (context.view ?? {}) as { draft?: CommentsView["draft"]; unplaced?: string };
        let view: CommentsView = { draft: given().draft ?? null, current: null, unplaced: [] };
        const listeners = new Set<() => void>();
        const tell = () => {
          for (const listener of [...listeners]) listener();
        };
        followingView.add(() => {
          // The editor finds none of the passages any more.
          if (given().unplaced)
            void store.query(queries.threads(id)).then((rows) => {
              view = { ...view, unplaced: rows.map((row) => row.id) };
              tell();
            });
        });
        const { page: id } = JSON.parse(open) as CommentsOpen;
        return commentsScreen(JSON.parse(open) as CommentsOpen, {
          ...ports,
          ...clockPorts,
          context: contextAs((from) => ({
            me: from.me as string | null,
            names: inOrder(from.names as Record<string, string>),
          })),
          view: {
            getSnapshot: () => view,
            subscribe(listener) {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
            set(next) {
              view = { ...view, ...next };
              tell();
            },
          },
        });
      }
      case "home":
        return homeScreen({
          ...ports,
          context: contextAs((from) => from as unknown as HomeContext),
          menus,
        });
      case "pageMenu":
        return pageMenuScreen(open, { ...ports, webUrl: menus.webUrl });
      case "rowActions":
        return rowActionsScreen({ ...ports, webUrl: menus.webUrl });
      case "pageHead":
        return pageHeadScreen(open, values());
      case "pageProperties":
        return pagePropertiesScreen(open, values());
      case "editProperty":
        return editPropertyScreen(JSON.parse(open) as EditPropertyOpen, values());
      case "movePage":
        return movePageScreen(open, { ...ports, ...find });
      case "trash":
        return trashScreen({ ...ports, dayText: monthDay });
      case "search":
        return searchScreen({ ...ports, ...find, prefetch() {}, menus });
      default:
        throw new Error(`There is no screen ${name}`);
    }
  }

  // Whether every open query has what it would answer now.
  let behind = "";
  async function current(): Promise<boolean> {
    for (const [key, { live, again }] of [...watched]) {
      const fresh = again();
      const [now, asked] = [await answered(live), await answered(fresh)];
      await fresh.close();
      if (now !== asked) {
        behind = key;
        return false;
      }
    }
    return true;
  }

  const harness: Harness & { watch: Watch; world: World } = {
    screen,
    world: { store, runtime, events, gated, gate: (gate) => gates.get(gate) ?? null },
    watch: {
      get asked() {
        return seen.asked;
      },
      get attempts() {
        return seen.attempts;
      },
      refusals: seen.refusals,
      held: () => listeners.size + contextListeners.size + timers.size + reading,
      leaveTree() {
        for (const leave of closing.splice(0)) leave();
      },
      context: () => context,
      rows: (sql) => store.db.getAll(sql, []),
      again: open,
    },
    async quiet() {
      const deadline = Date.now() + PATIENCE_MS;
      let still = 0;
      while (still < 2) {
        if (Date.now() > deadline)
          throw new Error(`${script.name} did not come to rest: ${behind}`);
        const queriesBefore = watched.size;
        await pause();
        const rests = running === 0 && (await current());
        still = rests && running === 0 && watched.size === queriesBefore ? still + 1 : 0;
      }
    },
    async act(step) {
      switch (step.do) {
        case "change":
          await execute(step.operation, step.input);
          return;
        case "context":
          setContext(step.set);
          return;
        case "arrange": {
          const row = await store.db.getOptional<{ database_id: string }>(
            "SELECT database_id FROM database_views WHERE id = ?",
            [step.view],
          );
          const [found] = row ? await queryDefinition(store, row.database_id) : [];
          const saved = found?.views.find((each) => each.id === step.view);
          if (saved) choices.change(saved, step.patch);
          return;
        }
        case "wait":
          clock += step.ms;
          for (const timer of [...timers]) {
            if (timer.at > clock) continue;
            timers.delete(timer);
            timer.then();
          }
          return;
        case "hold":
        case "fail": {
          const known = new Map<string, LiveRows<unknown>>();
          // What is there stays while the next answer is held; a failure is all there is.
          if (step.do === "hold")
            for (const [key, { live, gate }] of watched)
              if (gate === step.what && !live.state.isLoading) known.set(key, live.state);
          gates.set(step.what, {
            error: step.do === "fail" ? new Error(step.message) : null,
            known,
          });
          if (step.do === "hold")
            opened = new Promise((resolve) => {
              release = resolve;
            });
          if (step.what !== "writes" && step.what !== "server")
            for (const { tell } of [...listeners]) tell();
          return;
        }
        case "release": {
          gates.clear();
          release();
          for (const { tell } of [...listeners]) tell();
          while (waiting > 0) await pause();
        }
      }
    },
    async close() {
      release();
      for (const close of closing) close();
      for (const { live } of watched.values()) await live.close();
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  for (const step of script.before ?? []) {
    if (step.do === "dispatch") screen.dispatch(step.action as never);
    else await harness.act(step);
  }
  return harness;
}

// A recording read by another language has lost the order of an object's keys.
const inOrder = (names: Record<string, string>) =>
  new Map(Object.entries(names).sort(([a], [b]) => (a < b ? -1 : 1)));

function collectionContext(from: Record<string, unknown>): CollectionContext {
  const { names, ...rest } = from as Omit<CollectionContext, "names"> & {
    names: Record<string, string>;
  };
  return { ...rest, names: inOrder(names) };
}

const clockPorts = {
  now: () => NOW.getTime(),
  dayText: (timestamp: string) => monthDay(timestamp),
};

const monthDay = (timestamp: string) =>
  new Date(timestamp).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

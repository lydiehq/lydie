// Each plugin's own app (storage, permissions), contributions that act as the plugin that made
// them, and plugins that fail: rolled back, reported, and contained where they render.
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { createTestPlatform } from "@lydie/platform/testing";
import {
  ContributionBoundary,
  definePlugin,
  docPath,
  DocumentSlots,
  HOME_PATH,
  useApp,
} from "@lydie/plugin-api";
import type {
  AppApi,
  HostServices,
  PluginContext,
  PluginDef,
  SettingsSectionDef,
  ViewProps,
} from "@lydie/plugin-api";
import { createRuntime } from "@lydie/runtime";
import { openNodeStore } from "@lydie/store/node";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";

import { removeTempDatabases, tempDatabase } from "../../test/temp.ts";
import { createEventHub, createLocalBackend } from "../backend/local.ts";
import { handledOperations } from "../backend/registry.ts";
import { createMemoryStorage, pluginEnabled, setPluginEnabled } from "../host/stores.ts";
import type { DeviceStorage } from "../host/stores.ts";
import { startApp } from "../start.ts";
import { LydieApp } from "./LydieApp.tsx";

const WS = "01973200-0000-0000-0000-000000000000";
const closers: (() => Promise<void>)[] = [];
let quiet: { mockRestore(): void } | null = null;

afterEach(async () => {
  cleanup();
  quiet?.mockRestore();
  quiet = null;
  for (const fn of closers.splice(0).reverse()) await fn();
  await removeTempDatabases();
});

// Failures are logged on purpose here.
const hush = () => {
  quiet = spyOn(console, "error").mockImplementation(() => {});
};

async function setup(
  plugins: readonly PluginDef[],
  options: { storage?: DeviceStorage; services?: HostServices; holdMs?: number } = {},
) {
  const store = await openNodeStore({ path: tempDatabase() });
  const hub = createEventHub();
  const runtime = createRuntime({
    ...store.ports,
    registry: handledOperations(),
    events: hub.port,
    actor: { type: "user", id: "u1" },
  });
  const backend = createLocalBackend({
    store,
    runtime,
    events: hub,
    info: { workspaceId: WS, persistent: true },
  });
  const storage = options.storage ?? createMemoryStorage();
  const host = await startApp({
    backend,
    platform: createTestPlatform(),
    plugins,
    storage,
    layoutDebounceMs: 0,
    ...(options.services ? { services: options.services } : {}),
    ...(options.holdMs !== undefined ? { holdMs: options.holdMs } : {}),
  });
  closers.push(async () => {
    host.dispose();
    await host.layout.flush();
    await backend.close();
    await store.close();
  });
  return { host, backend, storage };
}

// A plugin that keeps its context for the test to look at.
function capturing(id: string, extra: Partial<PluginDef> = {}) {
  const seen: { ctx: PluginContext | null } = { ctx: null };
  const plugin = definePlugin({
    id,
    name: id,
    ...extra,
    activate(ctx) {
      seen.ctx = ctx;
      return extra.activate?.(ctx);
    },
  });
  return { plugin, seen };
}

describe("a plugin's own app", () => {
  test("storage is the plugin's: another plugin cannot read or overwrite it; the shared area is everyone's", async () => {
    const a = capturing("alpha");
    const b = capturing("beta");
    const { host, storage } = await setup([a.plugin, b.plugin]);
    const appA = a.seen.ctx!.app;
    const appB = b.seen.ctx!.app;
    expect(appA).not.toBe(appB);
    expect(appA).not.toBe(host.app);

    const heard: string[] = [];
    appA.storage.subscribe!("mode", () => heard.push("alpha"));
    appB.storage.subscribe!("mode", () => heard.push("beta"));
    appA.storage.set("mode", "dark");
    expect(appA.storage.get("mode")).toBe("dark");
    expect(appB.storage.get("mode")).toBeNull();
    appB.storage.set("mode", "light");
    expect(appA.storage.get("mode")).toBe("dark");
    expect(heard).toEqual(["alpha", "beta"]);
    expect(storage.get("plugin:alpha:mode")).toBe("dark");
    expect(storage.get("plugin:beta:mode")).toBe("light");

    appA.storage.shared!.set("inbox", "Notes");
    expect(appB.storage.shared!.get("inbox")).toBe("Notes");
    expect(storage.get("plugin:shared:inbox")).toBe("Notes");
    // The shell's own keys are its plugin's ("core").
    host.app.storage.set("shell.betaNoticeDismissed", true);
    expect(storage.get("plugin:core:shell.betaNoticeDismissed")).toBe(true);
  });

  test("what another window changes reaches this window's listeners and shortcuts", async () => {
    const memory = createMemoryStorage();
    const others = new Set<(key: string) => void>();
    const storage: DeviceStorage = {
      ...memory,
      subscribe(listener) {
        others.add(listener);
        return () => others.delete(listener);
      },
    };
    const elsewhere = (key: string, value: unknown) => {
      memory.set(key, value);
      for (const listener of others) listener(key);
    };
    const a = capturing("alpha");
    const { host } = await setup([a.plugin], { storage });
    const app = a.seen.ctx!.app;
    const heard: unknown[] = [];
    app.storage.subscribe!("theme", () => heard.push(app.storage.get("theme")));
    elsewhere("plugin:alpha:theme", "dark");
    expect(heard).toEqual(["dark"]);

    const binding = () => host.app.commands().find((c) => c.id === "core.newTab")?.keybindings;
    elsewhere("keymap", { "core.newTab": ["Mod+Y"] });
    expect(binding()).toEqual(["Mod+Y"]);

    host.dispose();
    expect(others.size).toBe(0);
  });

  test("keys stored under their old names move to the plugin's area on start", async () => {
    const storage = createMemoryStorage();
    storage.set("plugin:editor.fontSize", 17);
    const settings = capturing("settings");
    await setup([settings.plugin], { storage });
    expect(settings.seen.ctx!.app.storage.get("editor.fontSize")).toBe(17);
    expect(storage.get("plugin:editor.fontSize")).toBeNull();
  });

  test("privileged services and device members only with the declared permission", async () => {
    const account = { scope: { kind: "local", workspaceId: null } } as unknown as NonNullable<
      HostServices["account"]
    >;
    const collab = { open() {} } as unknown as NonNullable<HostServices["collab"]>;
    const services: HostServices = {
      account,
      collab,
      vault: { folder: "/notes", mcp: null, settings: null },
    };
    const plain = capturing("plain");
    const signedIn = capturing("signed-in", { permissions: ["account"] });
    const admin = capturing("admin", { permissions: ["plugins"] });
    const { host } = await setup([plain.plugin, signedIn.plugin, admin.plugin], { services });
    const plainApp = plain.seen.ctx!.app;
    expect(plainApp.services?.account).toBeUndefined();
    expect(plainApp.services?.vault).toBeUndefined();
    expect(plainApp.services?.collab).toBe(collab);
    expect(() => plainApp.plugins!.setEnabled("signed-in", false)).toThrow(/permission/);
    expect(plainApp.plugins!.list().length).toBe(3);

    const signedInApp = signedIn.seen.ctx!.app;
    expect(signedInApp.services?.account).toBeDefined();
    expect(signedInApp.services?.vault).toBeUndefined();

    admin.seen.ctx!.app.plugins!.setEnabled("plain", false);
    expect(host.app.plugins!.list().find((p) => p.id === "plain")?.enabled).toBe(false);
    expect(host.app.plugins!.list().find((p) => p.id === "signed-in")?.permissions).toEqual([
      "account",
    ]);
    // The shell has everything.
    expect(host.app.services?.vault?.folder).toBe("/notes");
    expect(host.app.services?.account).toBeDefined();
  });

  test("callbacks get the app of the plugin that contributed them, whoever calls them", async () => {
    const got: Record<string, AppApi> = {};
    const owner = capturing("owner", {
      activate(ctx) {
        ctx.commands.register({
          id: "owner.run",
          title: "Run",
          when: (app) => ((got.when = app), true),
          paletteTitle: (app) => ((got.paletteTitle = app), "Run now"),
          run: ({ app }) => void (got.run = app),
        });
        ctx.documentMenu.register({
          id: "stamp",
          label: "Stamp",
          run: (_doc, app) => void (got.menu = app),
        });
        ctx.views.register({
          path: "/owner",
          component: () => null,
          preload: (_path, app) => void (got.preload = app),
        });
        ctx.settings.register({
          id: "owner",
          title: "Owner",
          sections: (app) => (
            (got.sections = app),
            [{ title: "Rows", when: (app) => ((got.section = app), true) }]
          ),
          component: () => null,
        });
      },
    });
    const { host } = await setup([owner.plugin]);
    const mine = owner.seen.ctx!.app;
    host.app.commands();
    await host.app.runCommand("owner.run");
    const [item] = host.contributions.list("documentMenu");
    await item!.run({ id: "x", title: "X", parentId: null }, host.app);
    host.app.open("/owner");
    const page = host.contributions.list("settings").find((p) => p.id === "owner");
    const sections = page!.sections as (app: AppApi) => readonly SettingsSectionDef[];
    sections(host.app)[0]!.when!(host.app);
    expect(got.sections).toBe(mine);
    expect(got.section).toBe(mine);
    expect(got.when).toBe(mine);
    expect(got.paletteTitle).toBe(mine);
    expect(got.run).toBe(mine);
    expect(got.menu).toBe(mine);
    expect(got.preload).toBe(mine);
  });

  test("a document menu item that throws is a toast, not an unhandled rejection", async () => {
    const owner = capturing("owner", {
      activate(ctx) {
        ctx.documentMenu.register({
          id: "boom",
          label: "Explode",
          run: async () => {
            throw new Error("No luck");
          },
        });
      },
    });
    const { host } = await setup([owner.plugin]);
    const [item] = host.contributions.list("documentMenu");
    await item!.run({ id: "x", title: "X", parentId: null }, host.app);
    expect(host.toasts.get().at(-1)).toMatchObject({
      title: "Explode failed",
      description: "No luck",
      kind: "error",
    });
  });

  test("the document selection is one for the window: the latest published is current", async () => {
    const { host } = await setup([capturing("a").plugin, capturing("b").plugin]);
    const appA = host.bridge.appFor!("a");
    const appB = host.bridge.appFor!("b");
    const selection = (title: string) => {
      const docs = [{ id: title, title, parentId: null }];
      return { docs, top: docs, clear() {} };
    };
    let heard = 0;
    const off = host.app.documentSelection.subscribe(() => heard++);
    const first = selection("first");
    const second = selection("second");
    const withdrawFirst = appA.documentSelection.publish(first);
    expect(host.app.documentSelection.get()).toBe(first);
    const withdrawSecond = appB.documentSelection.publish(second);
    expect(appA.documentSelection.get()).toBe(second);
    withdrawFirst();
    expect(host.app.documentSelection.get()).toBe(second);
    withdrawSecond();
    expect(host.app.documentSelection.get()).toBeNull();
    expect(heard).toBe(4);
    off();
  });

  test("a document menu item's many gets its plugin's app; a throw is a toast", async () => {
    const got: { app?: AppApi; ids?: string[] } = {};
    const owner = capturing("owner", {
      activate(ctx) {
        ctx.documentMenu.register({
          id: "stamp",
          label: "Stamp",
          run() {},
          many: {
            label: (docs) => `Stamp ${docs.length}`,
            run: (docs, app) => void ((got.app = app), (got.ids = docs.map((d) => d.id))),
          },
        });
        ctx.documentMenu.register({
          id: "boom",
          label: "Explode",
          run() {},
          many: {
            label: (docs) => `Explode ${docs.length}`,
            run: async () => {
              throw new Error("No luck");
            },
          },
        });
      },
    });
    const { host } = await setup([owner.plugin]);
    const docs = [
      { id: "x", title: "X", parentId: null },
      { id: "y", title: "Y", parentId: null },
    ];
    const [stamp, boom] = host.contributions.list("documentMenu");
    await stamp!.many!.run(docs, host.app);
    expect(got.app).toBe(owner.seen.ctx!.app);
    expect(got.ids).toEqual(["x", "y"]);
    await boom!.many!.run(docs, host.app);
    expect(host.toasts.get().at(-1)).toMatchObject({
      title: "Explode 2 failed",
      description: "No luck",
      kind: "error",
    });
  });

  test("useApp() in a contribution is its plugin's app; in the shell, the shell's", async () => {
    const seen: { section?: AppApi; slot?: AppApi } = {};
    function Section() {
      seen.section = useApp();
      return <p>Section</p>;
    }
    const owner = capturing("owner", {
      activate(ctx) {
        ctx.sidebar.register({ id: "owner.section", component: Section });
      },
    });
    const { host } = await setup([owner.plugin]);
    render(<LydieApp host={host} />);
    await screen.findByText("Section");
    expect(seen.section).toBe(owner.seen.ctx!.app);
    expect(host.bridge.appFor!("owner")).toBe(owner.seen.ctx!.app);
    expect(host.bridge.app).toBe(host.app);
  });
});

describe("a plugin that is off", () => {
  const Offer = () => <p>Use Extra</p>;
  const extra = () => {
    const off: { ctx: PluginContext | null } = { ctx: null };
    const { plugin, seen } = capturing("extra", {
      optIn: true,
      whenOff(ctx) {
        off.ctx = ctx;
        ctx.notices.register({ id: "extra.offer", component: Offer });
      },
    });
    return { plugin, seen, off };
  };

  test("shows what it registers for that, and nothing else of itself", async () => {
    const { plugin, seen, off } = extra();
    const { host } = await setup([plugin]);
    expect(seen.ctx).toBeNull();
    expect(off.ctx).not.toBeNull();
    render(<LydieApp host={host} />);
    const notices = await screen.findByTestId("sidebar-notices");
    expect(notices.textContent).toContain("Use Extra");
  });

  test("turns itself on, and no other plugin", async () => {
    const { plugin, off } = extra();
    const other = capturing("other");
    const { storage } = await setup([plugin, other.plugin]);
    const app = off.ctx!.app;
    expect(() => app.plugins!.setEnabled("other", false)).toThrow(/permission/);
    app.plugins!.setEnabled("extra", true);
    expect(pluginEnabled(storage, plugin)).toBe(true);
    expect(pluginEnabled(storage, other.plugin)).toBe(true);
  });

  test("runs as any other once it is on", async () => {
    const { plugin, seen, off } = extra();
    const storage = createMemoryStorage();
    setPluginEnabled(storage, plugin, true);
    await setup([plugin], { storage });
    expect(seen.ctx).not.toBeNull();
    expect(off.ctx).toBeNull();
  });
});

describe("the sidebar's notices", () => {
  test("are one stack, the lowest order first, with the beta notice among them", async () => {
    const notice = (id: string, order: number) =>
      definePlugin({
        id,
        name: id,
        activate(ctx) {
          ctx.notices.register({ id: `${id}.notice`, order, component: () => <p>{id}</p> });
        },
      });
    const { host } = await setup([notice("late", 900), notice("early", 1)]);
    render(<LydieApp host={host} />);
    const stack = await screen.findByTestId("sidebar-notices");
    expect([...stack.children].map((slot) => slot.textContent)).toEqual([
      "early",
      expect.stringContaining("Lydie is in beta"),
      "late",
    ]);
    fireEvent.click(within(stack).getByRole("button", { name: "Dismiss" }));
    expect([...stack.children].map((slot) => slot.textContent)).toEqual(["early", "", "late"]);
  });
});

describe("plugins that fail", () => {
  test("a throwing activate removes what it registered and shows in the plugin list", async () => {
    hush();
    const broken = definePlugin({
      id: "broken",
      name: "Broken",
      activate(ctx) {
        ctx.commands.register({ id: "broken.go", title: "Go", run() {} });
        ctx.sidebar.register({ id: "broken.section", component: () => null });
        throw new Error("Half way");
      },
    });
    const { host } = await setup([broken]);
    expect(host.contributions.list("command").some((c) => c.id === "broken.go")).toBe(false);
    expect(host.contributions.list("sidebar")).toHaveLength(0);
    expect(host.pluginErrors.get()).toEqual([{ pluginId: "broken", error: new Error("Half way") }]);
    expect(host.app.plugins!.list().find((p) => p.id === "broken")?.error).toBe("Half way");
  });

  test("a plugin that fails after activate (a late load) is rolled back and reported", async () => {
    hush();
    let fail: ((error: unknown) => void) | null = null;
    let cleanedUp = 0;
    const late = definePlugin({
      id: "late",
      name: "Late",
      essential: true,
      activate(ctx) {
        fail = (error) => ctx.fail(error);
        ctx.commands.register({ id: "late.go", title: "Go", run() {} });
        return () => void cleanedUp++;
      },
    });
    const { host } = await setup([late]);
    let notified = 0;
    host.app.plugins!.subscribe!(() => notified++);
    expect(host.contributions.list("command").some((c) => c.id === "late.go")).toBe(true);
    fail!(new Error("Chunk failed to load"));
    expect(host.contributions.list("command").some((c) => c.id === "late.go")).toBe(false);
    expect(cleanedUp).toBe(1);
    expect(notified).toBe(1);
    expect(host.app.plugins!.list().find((p) => p.id === "late")?.error).toBe(
      "Chunk failed to load",
    );
    // An essential plugin says so.
    expect(host.toasts.get().at(-1)).toMatchObject({
      title: "Late could not start",
      kind: "error",
    });
  });

  test("settings asked for before their plugin is in open once it is, or not at all if it fails", async () => {
    hush();
    let late: PluginContext | null = null;
    const settings = definePlugin({
      id: "settings",
      name: "Settings",
      essential: true,
      activate: (ctx) => void (late = ctx),
    });
    const { host } = await setup([settings]);
    render(<LydieApp host={host} />);
    await act(() => host.app.runCommand("core.openSettings"));
    expect(screen.queryByText("The settings")).toBeNull();
    await act(async () => {
      late!.overlays.register({ id: "settings", component: () => <p>The settings</p> });
    });
    screen.getByText("The settings");

    const { host: failing } = await setup([settings]);
    await failing.app.runCommand("core.openSettings");
    late!.fail(new Error("Chunk failed to load"));
    expect(failing.overlay.get()).toBeNull();
    await failing.app.runCommand("core.openSettings");
    expect(failing.overlay.get()).toBeNull();
  });

  test("a second plugin with an id already taken is not started", async () => {
    hush();
    let started = 0;
    const one = definePlugin({ id: "twin", name: "One", activate: () => void started++ });
    const two = definePlugin({ id: "twin", name: "Two", activate: () => void started++ });
    const { host } = await setup([one, two]);
    expect(started).toBe(1);
    expect(host.pluginErrors.get().map((e) => e.error.message)).toEqual([
      "Another plugin already has the id twin",
    ]);
  });

  test("a contribution id already registered, or a command not named after its plugin, is refused", async () => {
    hush();
    const first = definePlugin({
      id: "first",
      name: "First",
      activate(ctx) {
        ctx.overlays.register({ id: "picker", component: () => null });
      },
    });
    const second = definePlugin({
      id: "second",
      name: "Second",
      activate(ctx) {
        const off = ctx.overlays.register({ id: "picker", component: () => <p>second</p> });
        off();
        ctx.commands.register({ id: "first.steal", title: "Steal", run() {} });
        ctx.commands.register({ id: "second.ok", title: "Fine", run() {} });
      },
    });
    const { host } = await setup([first, second]);
    expect(host.contributions.list("overlay").map((o) => o.pluginId)).toEqual(["first"]);
    expect(host.contributions.list("command").map((c) => c.id)).toContain("second.ok");
    expect(host.contributions.list("command").map((c) => c.id)).not.toContain("first.steal");
    expect(host.pluginErrors.get().map((e) => `${e.pluginId}: ${e.error.message}`)).toEqual([
      "second: Its overlay picker is already registered by first",
      "second: Command first.steal is not named after its plugin (second.…)",
    ]);
  });
});

describe("navigation entries", () => {
  const home = definePlugin({
    id: "home",
    name: "Home",
    activate(ctx) {
      ctx.sidebar.register({ id: "home", order: 2, component: () => <a href="/">Home</a> });
    },
  });
  const rows = () =>
    within(screen.getByTestId("sidebar"))
      .getAllByRole("link")
      .map((row) => row.textContent);

  test("rows stand between Home and Search by order, and leave nothing behind when disposed", async () => {
    const owner = capturing("owner");
    const { host } = await setup([home, owner.plugin]);
    render(<LydieApp host={host} />);
    const sidebar = screen.getByTestId("sidebar");
    const homeRow = within(sidebar).getByRole("region", { name: "home" });
    const search = within(sidebar).getByRole("button", { name: /^Search/ });
    expect(homeRow.nextElementSibling).toBe(search.parentElement);
    const before = sidebar.innerHTML;

    const { navigation } = owner.seen.ctx!;
    const offs: (() => void)[] = [];
    await act(async () => {
      offs.push(
        navigation.register({ id: "clips", title: "Clips", icon: <svg />, path: "/clips" }),
        navigation.register({
          id: "tasks",
          title: "Tasks",
          icon: <svg />,
          path: "/tasks",
          order: 1,
          badge: () => <>3</>,
        }),
        navigation.register({ id: "chats", title: "Chats", icon: <svg />, path: "/chats" }),
      );
    });
    expect(rows()).toEqual(["Home", "Tasks3", "Clips", "Chats"]);
    const last = within(sidebar).getByRole("link", { name: "Chats" });
    expect(last.nextElementSibling).toBe(search.parentElement);

    await act(async () => offs[1]!());
    expect(rows()).toEqual(["Home", "Clips", "Chats"]);
    await act(async () => offs.forEach((off) => off()));
    expect(sidebar.innerHTML).toBe(before);
  });

  test("a row opens its page as Home's does, and is current from the moment the tab goes there", async () => {
    const gate = Promise.withResolvers<void>();
    const owner = capturing("owner", {
      activate(ctx) {
        ctx.views.register({ path: HOME_PATH, component: () => null });
        ctx.views.register({ path: "/tasks", component: () => null, preload: () => gate.promise });
        ctx.navigation.register({ id: "tasks", title: "Tasks", icon: <svg />, path: "/tasks" });
      },
    });
    const { host } = await setup([owner.plugin], { holdMs: 60_000 });
    render(<LydieApp host={host} />);
    const row = screen.getByRole("link", { name: "Tasks" });
    expect(row.getAttribute("href")).toBe(host.app.href("/tasks"));
    expect(row.getAttribute("aria-current")).toBeNull();

    await act(async () => void fireEvent.click(row));
    expect(host.app.activeTab()).toMatchObject({ path: HOME_PATH, opening: "/tasks" });
    expect(row.getAttribute("aria-current")).toBe("page");
    await act(async () => gate.resolve());
    expect(host.app.activeTab()?.path).toBe("/tasks");
    expect(row.getAttribute("aria-current")).toBe("page");

    await act(async () => host.app.open(HOME_PATH));
    expect(row.getAttribute("aria-current")).toBeNull();
    const tabs = host.app.tabs().length;
    await act(async () => void fireEvent.click(row, { ctrlKey: true }));
    expect(host.app.tabs()).toHaveLength(tabs + 1);
  });

  test("the row of a plugin that is not out yet carries the Admin badge", async () => {
    const entry = (id: string, title: string) => ({ id, title, icon: <svg />, path: `/${id}` });
    const out = capturing("out", {
      activate: (ctx) => void ctx.navigation.register(entry("clips", "Clips")),
    });
    const early = capturing("early", {
      adminOnly: true,
      activate: (ctx) => void ctx.navigation.register(entry("tasks", "Tasks")),
    });
    const { host } = await setup([out.plugin, early.plugin]);
    render(<LydieApp host={host} />);
    expect(rows()).toEqual(["Clips", "TasksAdmin"]);
  });

  test("a second entry with a taken id is refused; the first stays", async () => {
    hush();
    const entry = (title: string) => ({ id: "tasks", title, icon: <svg />, path: "/tasks" });
    const first = capturing("first", { activate: (ctx) => ctx.navigation.register(entry("One")) });
    const second = capturing("second", {
      activate: (ctx) => ctx.navigation.register(entry("Two"))(),
    });
    const { host } = await setup([first.plugin, second.plugin]);
    render(<LydieApp host={host} />);
    expect(rows()).toEqual(["One"]);
    expect(host.pluginErrors.get().map((e) => `${e.pluginId}: ${e.error.message}`)).toEqual([
      "second: Its navigation tasks is already registered by first",
    ]);
  });
});

describe("contributions that crash where they render", () => {
  test("a crashing page slot is contained; the slots beside it stay mounted", async () => {
    hush();
    const mounts = { calm: 0, body: 0 };
    function Calm() {
      useEffect(() => void mounts.calm++, []);
      return <p>Calm header</p>;
    }
    function Crash(): never {
      throw new Error("Slot broke");
    }
    function Editor() {
      useEffect(() => void mounts.body++, []);
      return <p>Editor</p>;
    }
    function Page({ tab }: ViewProps) {
      return (
        <div>
          <DocumentSlots slot="header" docId={tab.path} />
          <DocumentSlots slot="body" docId={tab.path} fallback={<Editor />} />
        </div>
      );
    }
    const slots = definePlugin({
      id: "slots",
      name: "Slots",
      activate(ctx) {
        ctx.views.register({ path: "/d/:id", component: Page });
        ctx.documents.register({ id: "calm", slot: "header", component: Calm });
        ctx.documents.register({ id: "crash", slot: "header", component: Crash });
        ctx.documents.register({ id: "crash-body", slot: "body", component: Crash });
      },
    });
    const { host } = await setup([slots]);
    await act(async () => host.app.open(docPath("01973200-0000-0000-0000-0000000000aa")));
    render(<LydieApp host={host} />);
    await screen.findByText("Calm header");
    expect(screen.getAllByText("Page slot (slots) failed")).toHaveLength(1);
    // A crashed body slot says so and shows the rest of the chain: the editor.
    expect(screen.getByText("Page (slots) failed")).toBeTruthy();
    expect(screen.getByText("Editor")).toBeTruthy();
    expect(mounts).toEqual({ calm: 1, body: 1 });
  });

  test("ContributionBoundary without a host scope still contains a crash", async () => {
    hush();
    function Crash(): never {
      throw new Error("Nope");
    }
    render(
      <div>
        <ContributionBoundary pluginId="x" label="Thing" fallback={<p>Fallback</p>}>
          <Crash />
        </ContributionBoundary>
        <p>Sibling</p>
      </div>,
    );
    expect(screen.getByText("Fallback")).toBeTruthy();
    expect(screen.getByText("Sibling")).toBeTruthy();
  });
});

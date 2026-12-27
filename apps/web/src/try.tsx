// The try-outs: the whole app mounted into a page that is not the app, on a workspace that lives
// in memory only (the browser's folder and its index, `openMemoryFolder`). Nothing is kept and nothing is written to the page's storage, and no Web Lock is
// taken, so it never competes with the app on its own host (single-tab browsers). Where notes are
// kept is the app's host (`appUrl`).
//
// `mountTry`: the app is the page. The page paints a static copy of the app with its own content
// (`about`) in the first tab, and calls it when the visitor first interacts. The app starts hidden,
// takes the page's element into its "About Lydie" tab once it has painted, and resolves; the page
// then shows it in the same frame.
//
// `mountTemplateTry`: the app is a box on the page, with a template added and open (`embed.ts` and
// `scope-css.ts` keep the app and the page apart).
//
// `mountDemoTry`: the same box, with the demo workspace (`scripts/seed/demo.ts`) in it.
import { createMemoryStorage, LydieApp, startApp } from "@lydie/app";
import type { Host } from "@lydie/app";
import { createLocalBackend } from "@lydie/app/backend";
import type { WindowState } from "@lydie/platform";
import { definePlugin, docPath, PageLink, templateSummary, useActiveTab } from "@lydie/plugin-api";
import type { PluginDef, TabPath } from "@lydie/plugin-api";
import { sidebarItemStyles } from "@lydie/plugin-api/ui";
import { createGettingStarted } from "@lydie/runtime";
import type { Runtime } from "@lydie/runtime";
import { Button, LydieMark, StatusBanner } from "@lydie/ui";
import { StrictMode, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { canEmbed, keepKeysInside, loadStylesheet, markPage } from "./embed.ts";
import { browserExports } from "./exports.ts";
import { openMemoryFolder } from "./local-folder.ts";
import { createWebPlatform } from "./platform.ts";
import { plugins, tryPlugins } from "./plugins.ts";
import { COLLECTION_VIEW_STATE, demoTabs } from "./try-demo.ts";
import type { DemoTab } from "./try-demo.ts";

export { canEmbed };

export type TryOptions = {
  // The app on its own host, where notes are kept.
  appUrl: string;
  // The page's own content, shown in the "About Lydie" tab. It is moved into the app, not copied,
  // so its scroll position, focus and form input carry over.
  about: HTMLElement;
  // Shows the app (until then the page keeps it hidden) and drops the page's static copy. Called
  // in the frame the app takes `about`, so no frame shows neither.
  show: () => void;
};

// What a page whose sidebar is hidden counts as narrow: the app has no layout of its own for it.
export const NARROW = "(max-width: 767px)";

const WORKSPACE_NAME = "Try Lydie";
// Fixed, so what the app paints (the workspace's icon, the ids of its Getting started pages) is
// the same every time: the site paints a captured copy of it before the app starts.
const WORKSPACE_ID = "01937a00-0000-7000-8000-000000000001";
const ABOUT_PATH: TabPath = "/about";
const ABOUT_TITLE = "About Lydie";

type About = {
  element: HTMLElement;
  // The About view's box, while it is mounted.
  container: HTMLElement | null;
  // Set once the element has moved in: a view mounted later takes it at once.
  adopted: boolean;
};

function aboutPlugin(about: About) {
  function AboutView() {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      const container = ref.current!;
      about.container = container;
      if (about.adopted) container.append(about.element);
      return () => {
        if (about.container === container) about.container = null;
      };
    }, []);
    return <div ref={ref} className="flex min-h-0 grow flex-col" data-testid="about" />;
  }

  function AboutLink() {
    const current = useActiveTab()?.path === ABOUT_PATH;
    return (
      <PageLink
        path={ABOUT_PATH}
        aria-current={current ? "page" : undefined}
        className={sidebarItemStyles({ isCurrent: current, className: "mx-2 gap-1.5 px-1.5" })}
      >
        <LydieMark size={16} className="text-gray-400" />
        {ABOUT_TITLE}
      </PageLink>
    );
  }

  return definePlugin({
    id: "try-about",
    name: ABOUT_TITLE,
    description: "The marketing site's page, as the try-out's first tab.",
    essential: true,
    activate(ctx) {
      ctx.views.register({
        path: ABOUT_PATH,
        component: AboutView,
        title: ABOUT_TITLE,
        icon: <LydieMark size={16} />,
      });
      // Above Home (2).
      ctx.sidebar.register({ id: "try-about", order: 1, component: AboutLink });
    },
  });
}

type TryRuntime = Runtime;

// The desktop app's window on macOS (`apps/desktop/src/main/windows.ts`): a title bar the app
// draws, with room at its left for the window buttons.
const MAC_WINDOW: WindowState = {
  focused: true,
  maximized: false,
  fullscreen: false,
  titleBar: { style: "hidden-inset", height: 44, insetLeft: 80, insetRight: 0 },
  cornerRadius: 0,
};

// The app on an empty workspace in memory. `fill` writes what the workspace starts with, before the
// app opens on it.
async function startTry<T>(options: {
  plugins: PluginDef[];
  fill: (runtime: TryRuntime, workspaceId: string) => Promise<T>;
  storage?: ReturnType<typeof createMemoryStorage>;
  name?: string;
  macWindow?: boolean;
}): Promise<{ host: Host; filled: T }> {
  const web = createWebPlatform();
  const workspaceName = options.name ?? WORKSPACE_NAME;
  // The page's tab keeps its own title.
  const windows = { ...web.windows, setTitle: () => {} };
  const platform = options.macWindow
    ? {
        ...web,
        capabilities: { ...web.capabilities, customTitleBar: true },
        windows: { ...windows, state: () => MAC_WINDOW },
      }
    : { ...web, windows };
  const workspaceId = WORKSPACE_ID;
  const { vault } = await openMemoryFolder({
    workspaceId,
    name: workspaceName,
    gettingStarted: false,
    exports: browserExports(),
  });
  const backend = createLocalBackend({
    store: vault.store,
    runtime: vault.runtime,
    blob: vault.blob,
    events: { port: { publish() {} }, subscribe: (listener) => vault.subscribe(listener) },
    info: { workspaceId, persistent: false, ephemeral: true },
  });
  const filled = await options.fill(vault.runtime, workspaceId);
  const host = await startApp({
    backend,
    platform,
    plugins: options.plugins,
    services: {
      about: {
        licence: "AGPL-3.0-only",
        sourceUrl: "https://github.com/lydiehq/lydie",
        version: platform.app.version,
        shell: "web",
      },
    },
    // Settings and layout stay in the page too.
    storage: options.storage ?? createMemoryStorage(),
  });
  return { host, filled };
}

function TryBanner({
  children,
  action,
  href,
}: {
  children: ReactNode;
  action: string;
  href: string;
}) {
  return (
    <StatusBanner
      kind="offline"
      action={
        <Button size="xs" onPress={() => window.location.assign(href)}>
          {action}
        </Button>
      }
    >
      {children}
    </StatusBanner>
  );
}

// Resolves on the first animation frame where `ready` holds, or after `timeoutMs` regardless.
function frameWhen(ready: () => boolean, timeoutMs: number): Promise<void> {
  const until = performance.now() + timeoutMs;
  return new Promise((resolve) => {
    const check = () => {
      if (ready() || performance.now() > until) resolve();
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
}

// Moves the page's element into the app, shows the app, and restores the element's scroll
// position and focus (an element in a hidden app cannot take focus).
function adopt(about: About, container: HTMLElement, show: () => void) {
  const { element } = about;
  const scroll = element.scrollTop;
  const active = document.activeElement;
  const focused = active instanceof HTMLElement && element.contains(active) ? active : null;
  const field =
    focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement ? focused : null;
  const start = field?.selectionStart ?? null;
  const end = field?.selectionEnd ?? null;
  container.append(element);
  about.adopted = true;
  show();
  element.scrollTop = scroll;
  focused?.focus({ preventScroll: true });
  if (field && start !== null && end !== null) field.setSelectionRange(start, end);
}

// Starts the app in `element`, which the page keeps hidden until `show`. Once the app has painted
// its sidebar, it takes `about` and calls `show` in the same animation frame. Once per page.
export async function mountTry(element: HTMLElement, options: TryOptions): Promise<void> {
  const about: About = { element: options.about, container: null, adopted: false };
  const { host } = await startTry({
    plugins: [aboutPlugin(about), ...plugins],
    fill: (runtime, workspaceId) =>
      runtime.transaction(
        "Getting started",
        (ops) => createGettingStarted(ops, { workspaceId, mode: "try" }),
        { history: false },
      ),
  });
  if (matchMedia(NARROW).matches) host.shell.set((s) => ({ ...s, sidebarOpen: false }));
  host.app.open(ABOUT_PATH);
  createRoot(element).render(
    <StrictMode>
      <LydieApp
        host={host}
        banner={
          <TryBanner action="Open Lydie" href={options.appUrl}>
            You are trying Lydie. Nothing you write here is kept.
          </TryBanner>
        }
      />
    </StrictMode>,
  );
  await frameWhen(
    () => about.container !== null && element.querySelector("[data-testid=tree-row]") !== null,
    3000,
  );
  if (about.container) adopt(about, about.container, options.show);
  else options.show();
}

export type TemplateTryOptions = {
  // Which template (`TEMPLATES` in `@lydie/contract`).
  slug: string;
  // The app on its own host, where the template can be added for good.
  appUrl: string;
  // The app's stylesheet, scoped (`scopedAppCss` in `@lydie/web/vite`), by URL.
  stylesheet: string;
  theme?: "light" | "dark";
};

// Starts the app in `element`, a box with a size of its own, with the template added and its top
// page open. Resolves once that page has painted; until then the page keeps the box hidden (laid
// out, not `display: none`). Rejects when the app cannot start, and leaves the page as it was.
// Once per page.
export async function mountTemplateTry(
  element: HTMLElement,
  options: TemplateTryOptions,
): Promise<void> {
  const template = templateSummary(options.slug);
  if (!template) throw new Error(`There is no template "${options.slug}"`);
  if (!canEmbed()) throw new Error("This browser cannot show the app inside a page");
  markPage(element);

  const storage = createMemoryStorage();
  const theme = options.theme ?? "light";
  storage.set("plugin:settings:appearance.theme", theme);
  const [{ host, filled: documentId }] = await Promise.all([
    startTry({
      plugins: tryPlugins,
      storage,
      fill: (runtime, workspaceId) =>
        runtime.transaction(
          `Add ${template.title}`,
          async (ops) => {
            const { document } = await ops.template.install({
              workspaceId,
              template: options.slug,
              parentId: null,
            });
            return document.id;
          },
          { history: false },
        ),
    }),
    loadStylesheet(options.stylesheet),
  ]);
  // The settings plugin sets this too, but loads later.
  document.documentElement.classList.toggle("dark", theme === "dark");
  host.shell.set((s) => ({ ...s, sidebarOpen: false, panelOpen: false }));
  host.app.openDoc(documentId, { mode: "replace" });

  keepKeysInside(element);
  createRoot(element).render(
    <StrictMode>
      <LydieApp
        framed
        host={host}
        banner={
          <TryBanner
            action="Add to Lydie"
            href={new URL(`template/${options.slug}`, options.appUrl).href}
          >
            You are trying the {template.title} template. Nothing you change here is kept.
          </TryBanner>
        }
      />
    </StrictMode>,
  );
  await frameWhen(() => element.querySelector(".ProseMirror") !== null, 5000);
  // Its collection is in a chunk of its own: shown with its rows, if they come soon.
  await frameWhen(() => element.querySelector("[data-card], [role=row]") !== null, 2000);
}

export type DemoTryOptions = {
  // The app on its own host, where notes are kept.
  appUrl: string;
  // The app's stylesheet, scoped (`scopedAppCss` in `@lydie/web/vite`), by URL.
  stylesheet: string;
  theme?: "light" | "dark";
  workspaceName?: string;
  // YYYY-MM-DD: the day the demo's dates are counted from. Default: today.
  today?: string;
  // The pages open as tabs, by title; the first is the one shown.
  tabs: DemoTab[];
  // As the desktop app's window on macOS: a title bar row, with room at its left for the window
  // buttons. The page draws those: three 12 px circles, 8 px apart, 16 px from the left and 18 px
  // from the top of the box.
  macWindow?: boolean;
  // The sidebar's width in pixels. Default: the app's.
  sidebarWidth?: number;
};

// Starts the app in `element`, a box with a size of its own, on the demo workspace, with the
// sidebar open. Resolves once the first tab's page has painted; until then the page keeps the box
// hidden (laid out, not `display: none`). Rejects when the app cannot start, and leaves the page
// as it was. Once per page.
export async function mountDemoTry(element: HTMLElement, options: DemoTryOptions): Promise<void> {
  if (!canEmbed()) throw new Error("This browser cannot show the app inside a page");
  markPage(element);

  const storage = createMemoryStorage();
  const theme = options.theme ?? "light";
  storage.set("plugin:settings:appearance.theme", theme);
  // The page says what this is; the sidebar's room is for the workspace.
  storage.set("plugin:core:shell.betaNoticeDismissed", true);
  const [{ host, filled: tabs }] = await Promise.all([
    startTry({
      plugins: tryPlugins,
      storage,
      ...(options.workspaceName ? { name: options.workspaceName } : {}),
      ...(options.macWindow ? { macWindow: true } : {}),
      fill: async (runtime, workspaceId) => {
        const { seedDemo } = await import("../../../scripts/seed/demo.ts");
        await runtime.transaction(
          "Demo workspace",
          (ops) =>
            seedDemo(ops, { workspaceId, ...(options.today ? { today: options.today } : {}) }),
          { history: false },
        );
        return demoTabs(runtime.ops, workspaceId, options.tabs);
      },
    }),
    loadStylesheet(options.stylesheet),
  ]);
  // The settings plugin sets this too, but loads later.
  document.documentElement.classList.toggle("dark", theme === "dark");
  host.shell.set((s) => ({
    ...s,
    sidebarOpen: true,
    panelOpen: false,
    ...(options.sidebarWidth ? { sidebarWidth: options.sidebarWidth } : {}),
  }));
  // Straight to the layout: `app.open` waits for a page's data and drops an open still waiting
  // when the next comes. A background tab goes in right after the one in front, so the others are
  // added last first.
  const [front, ...behind] = tabs;
  const openTab = (tab: (typeof tabs)[number], mode: "replace" | "background") =>
    host.dispatch({
      type: "open",
      path: docPath(tab.id),
      mode,
      ...(tab.view ? { state: { [COLLECTION_VIEW_STATE]: tab.view } } : {}),
    });
  if (front) openTab(front, "replace");
  for (const tab of behind.reverse()) openTab(tab, "background");

  keepKeysInside(element);
  createRoot(element).render(
    <StrictMode>
      <LydieApp framed host={host} />
    </StrictMode>,
  );
  await frameWhen(() => element.querySelector("[data-testid=tree-row]") !== null, 5000);
  await frameWhen(
    () => element.querySelector(".ProseMirror, [data-card], [role=row]") !== null,
    3000,
  );
}

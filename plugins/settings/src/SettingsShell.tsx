import { ContributionBoundary, useApp, useContributions } from "@lydie/plugin-api";
import type { Contributed } from "@lydie/plugin-api";
import {
  Button,
  CloseRegular,
  createEscapeStack,
  Dialog,
  EmptyState,
  Heading,
  LeftRegular,
  Modal,
  RightRegular,
  SearchField,
  SettingsEscapeContext,
  sidebarItemStyles,
} from "@lydie/plugin-api/ui";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import clsx from "./clsx.ts";
import { groupPages, resolvePage, searchPages } from "./navigation.ts";

export type SettingsOverlayProps = {
  page?: string | null;
  path?: string | null;
};

type Page = Contributed<"settings">;

// The settings: a large overlay over the app, with a searchable navigation of the pages plugins
// contribute, the page, and (inside the page) an optional details panel. The open page is the
// overlay's props, so the host can keep it in the URL (`settings/<page>/<path>`, see the
// overlay's `url` in index.tsx); Escape closes the details panel first, then the settings.
// On a phone (below `md`) the navigation and the page take turns: `/settings` is the list, a
// page has a back button to it.
export function SettingsShell({ close, props }: { close: () => void; props: unknown }) {
  const app = useApp();
  const options = (props ?? {}) as SettingsOverlayProps;
  const all = useContributions("settings");
  const pages = all.filter((p) => !p.when || p.when(app));
  const pageId = options.page ?? null;
  const path = options.path ?? null;
  const [query, setQuery] = useState("");
  const [stack] = useState(createEscapeStack);
  const contentRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const narrow = useNarrow();

  // A page reached by deep link may be hidden from the navigation (`when`), but still opens.
  const current = resolvePage(all, pageId);
  const results = searchPages(pages, query);
  const groups = groupPages(query ? results : pages);
  // The list alone on a phone marks no page: none is open.
  const currentId = pageId || !narrow ? (current?.id ?? null) : null;

  const show = (id: string | null, nextPath: string | null) =>
    app.overlays.open("settings", { page: id, path: nextPath } satisfies SettingsOverlayProps);

  // Opened without a page: the first one, by name (on a phone, the list). A named page that is
  // not there yet (its plugin is still loading) keeps its name.
  const firstId = pageId || narrow ? null : (current?.id ?? null);
  useEffect(() => {
    if (firstId) app.overlays.open("settings", { page: firstId, path: null });
  }, [app, firstId]);

  // On a phone the view that had focus is gone after a step in or out: focus goes to the new
  // page's title, or back to the list's entry for the page just left.
  const focusAfter = useRef<{ page: string } | { nav: string } | null>(null);
  useEffect(() => {
    const target = focusAfter.current;
    focusAfter.current = null;
    if (!target) return;
    if ("page" in target) contentRef.current?.querySelector<HTMLElement>("h1")?.focus();
    else
      navRef.current
        ?.querySelector<HTMLElement>(`[data-settings-nav="${CSS.escape(target.nav)}"]`)
        ?.focus();
  }, [pageId]);

  const back = () => {
    if (current) focusAfter.current = { nav: current.id };
    show(null, null);
  };

  // Closing animates out like the other dialogs: the Modal closes first, and the host is told
  // once react-aria has unmounted the content after its exit transition (`CloseWhenGone`).
  const [isOpen, setOpen] = useState(true);
  const dismiss = () => setOpen(false);

  const goTo = (id: string, nextPath: string | null = null) => {
    if (narrow) focusAfter.current = { page: id };
    show(id, nextPath);
    contentRef.current?.scrollTo({ top: 0 });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (navRef.current?.contains(event.target as Node)) onNavKeyDown(event);
  };

  // Escape anywhere (focus can fall back to the page after a menu closes): the innermost layer
  // first. Overlays inside (selects, dialogs) stop the Escapes they handle themselves.
  const dismissRef = useRef(dismiss);
  useLayoutEffect(() => {
    dismissRef.current = dismiss;
  });
  useEffect(() => {
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      if (!stack.pop()) dismissRef.current();
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [stack]);

  // Up and down move between the navigation's pages.
  const onNavKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...(navRef.current?.querySelectorAll<HTMLElement>("[data-settings-nav]") ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index === -1) return;
    event.preventDefault();
    const next =
      items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length];
    next?.focus();
  };

  return (
    <Modal
      isOpen={isOpen}
      size="screen"
      isDismissable
      isKeyboardDismissDisabled
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      {/* On a phone the settings fill the screen. The Modal takes no class of its own, so the
          dialog reaches its parent (the modal: corners, shadow) and grandparent (the backdrop's
          padding) through `:has`. */}
      <Dialog
        aria-label="Settings"
        className="h-full max-md:[*:has(>&)]:rounded-none max-md:[*:has(>&)]:shadow-none max-md:[*:has(>*>&)]:p-0"
      >
        <CloseWhenGone isOpen={isOpen} close={close} />
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape for the dialog */}
        <div className="flex h-full flex-col" onKeyDown={onKeyDown}>
          <SettingsEscapeContext value={stack}>
            <header className="relative flex h-12 shrink-0 items-center justify-center border-b border-gray-950/5">
              {/* As wide as the navigation's items below it, at the close button's height. */}
              <SearchField
                size="sm"
                aria-label="Search settings"
                placeholder="Search settings"
                value={query}
                onChange={setQuery}
                onSubmit={() => {
                  if (!results[0]) return;
                  goTo(results[0].id);
                  setQuery("");
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    navRef.current?.querySelector<HTMLElement>("[data-settings-nav]")?.focus();
                  } else {
                    // react-aria stops every key by default; an Escape on an empty field must
                    // still reach the window and close the settings.
                    event.continuePropagation();
                  }
                }}
                className={clsx(
                  "absolute left-2 w-56 max-w-[40%] max-md:right-12 max-md:w-auto max-md:max-w-none",
                  pageId && "max-md:hidden",
                )}
              />
              {pageId && (
                <Button
                  variant="ghost"
                  aria-label="Back to settings"
                  className="absolute left-2 md:hidden"
                  onPress={back}
                >
                  <LeftRegular data-icon="inline-start" />
                  Settings
                </Button>
              )}
              {/* On a phone the search or the back button says where you are. */}
              <Heading slot="title" className="text-sm font-medium text-gray-900 max-md:sr-only">
                Settings
              </Heading>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Close settings"
                className="absolute right-2.5"
                onPress={dismiss}
              >
                <CloseRegular className="size-4" />
              </Button>
            </header>
            <div className="flex min-h-0 flex-1">
              {/* The border sits on a wrapper: the nav's scroll fade would fade it too. */}
              <div
                className={clsx(
                  "flex w-60 shrink-0 flex-col border-r border-gray-950/5 max-md:w-full max-md:border-r-0",
                  pageId && "max-md:hidden",
                )}
              >
                <nav
                  ref={navRef}
                  aria-label="Settings sections"
                  className="min-h-0 grow scroll-fade overflow-y-auto p-2 pt-4"
                >
                  {groups.length === 0 && (
                    <p className="px-2 py-1 text-sm text-gray-500">No settings match “{query}”</p>
                  )}
                  {groups.map((group) => (
                    <div key={group.title} className="mb-4">
                      <h2 className="px-2 pb-1 text-xs font-medium text-gray-500">{group.title}</h2>
                      <ul className="flex flex-col">
                        {group.pages.map((p) => (
                          <li key={`${p.pluginId}:${p.id}`}>
                            <button
                              type="button"
                              data-settings-nav={p.id}
                              aria-current={p.id === currentId ? "page" : undefined}
                              onClick={() => goTo(p.id)}
                              className={sidebarItemStyles({
                                isCurrent: p.id === currentId,
                                className: clsx(
                                  "w-full gap-2 px-2 text-left max-md:h-11 max-md:text-base",
                                  p.id === currentId && "text-gray-900",
                                ),
                              })}
                            >
                              {p.icon}
                              <span className="truncate">{p.title}</span>
                              <RightRegular
                                aria-hidden
                                className="ml-auto size-4 shrink-0 text-gray-400 md:hidden"
                              />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </nav>
              </div>
              <div
                ref={contentRef}
                tabIndex={-1}
                data-testid="settings-content"
                className={clsx(
                  "relative min-w-0 flex-1 overflow-y-auto outline-none",
                  !pageId && "max-md:hidden",
                )}
              >
                {!pageId && narrow ? null : current ? (
                  <PageFrame key={`${current.pluginId}:${current.id}`} page={current}>
                    <current.component path={path} navigate={(next) => show(current.id, next)} />
                  </PageFrame>
                ) : (
                  <EmptyState title="No settings pages." />
                )}
              </div>
            </div>
          </SettingsEscapeContext>
        </div>
      </Dialog>
    </Modal>
  );
}

// Below Tailwind's `md` (48rem), where the layout's `max-md:` classes apply.
const NARROW = "(max-width: 47.99rem)";

function subscribeNarrow(onChange: () => void) {
  if (typeof matchMedia !== "function") return () => {};
  const query = matchMedia(NARROW);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function useNarrow() {
  return useSyncExternalStore(
    subscribeNarrow,
    () => typeof matchMedia === "function" && matchMedia(NARROW).matches,
    () => false,
  );
}

// Calls `close` when it unmounts after the Modal was closed. While open, an unmount (the host
// closed the overlay itself, or Strict Mode's rehearsal) is not ours to report.
function CloseWhenGone({ isOpen, close }: { isOpen: boolean; close: () => void }) {
  const latest = useRef({ isOpen, close });
  useLayoutEffect(() => {
    latest.current = { isOpen, close };
  });
  useEffect(
    () => () => {
      if (!latest.current.isOpen) latest.current.close();
    },
    [],
  );
  return null;
}

function PageFrame({ page, children }: { page: Page; children: ReactNode }) {
  return (
    <div
      className="mx-auto max-w-2xl px-9 pt-14 pb-10 max-md:px-7 max-md:pt-6"
      data-testid={`settings-page-${page.id}`}
    >
      {/* Focusable for a phone's step into the page (focusAfter). */}
      <h1 tabIndex={-1} className="text-xl font-medium text-gray-900 outline-none">
        {page.title}
      </h1>
      {page.description && <p className="mt-1 text-sm text-gray-500">{page.description}</p>}
      <div className="mt-8">
        {/* A failing page shows its error in place; the navigation keeps working. */}
        <ContributionBoundary pluginId={page.pluginId} label={`${page.title} settings`}>
          {children}
        </ContributionBoundary>
      </div>
    </div>
  );
}

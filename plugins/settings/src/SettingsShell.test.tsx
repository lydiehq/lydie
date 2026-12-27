// A settings page another plugin contributed: it sees its own plugin's app, and a crash stays in
// the page while the navigation keeps working.
import { afterEach, expect, spyOn, test } from "bun:test";

import { HostProvider, useApp } from "@lydie/plugin-api";
import type { AppApi, Contributed, HostBridge } from "@lydie/plugin-api";
import { SettingsSection } from "@lydie/plugin-api/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { SettingsShell } from "./SettingsShell.tsx";

let quiet: { mockRestore(): void } | null = null;
let media: { mockRestore(): void } | null = null;
afterEach(() => {
  cleanup();
  quiet?.mockRestore();
  media?.mockRestore();
});

test("a crashing page shows its error in place; the navigation and other pages stay", async () => {
  quiet = spyOn(console, "error").mockImplementation(() => {});
  const apps = new Map<string, AppApi>();
  const appFor = (id: string) => {
    if (!apps.has(id)) apps.set(id, { overlays: { open() {}, close() {} } } as unknown as AppApi);
    return apps.get(id)!;
  };
  const seen: { app: AppApi | null } = { app: null };
  function Fine() {
    seen.app = useApp();
    return <p>Fine page</p>;
  }
  function Boom(): never {
    throw new Error("Out of order");
  }
  const pages: Contributed<"settings">[] = [
    { id: "boom", title: "Boom", component: Boom, pluginId: "alpha" },
    { id: "fine", title: "Fine", component: Fine, pluginId: "beta" },
  ];
  const host = {
    app: appFor("settings"),
    appFor,
    contributions: { list: () => pages, subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  const view = (page: string) => (
    <HostProvider host={host}>
      <SettingsShell close={() => {}} props={{ page }} />
    </HostProvider>
  );

  const { rerender } = render(view("boom"));
  expect(await screen.findByText("Boom settings (alpha) failed")).toBeTruthy();
  const nav = screen.getByRole("button", { name: "Fine" });
  rerender(view("fine"));
  expect(await screen.findByText("Fine page")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Fine" })).toBe(nav);
  expect(seen.app).toBe(appFor("beta"));
});

test("on a phone the list and a page take turns, and the back button returns to the list", async () => {
  // Every media query matches: below `md`.
  media = spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: true,
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList,
  );
  const opened: unknown[] = [];
  const app = {
    overlays: { open: (_id: string, props: unknown) => opened.push(props), close() {} },
  } as unknown as AppApi;
  function Fine() {
    return <p>Fine page</p>;
  }
  const pages: Contributed<"settings">[] = [
    { id: "fine", title: "Fine", component: Fine, pluginId: "beta" },
  ];
  const host = {
    app,
    appFor: () => app,
    contributions: { list: () => pages, subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  const view = (page: string | null) => (
    <HostProvider host={host}>
      <SettingsShell close={() => {}} props={{ page }} />
    </HostProvider>
  );

  // Without a page: the list, with nothing marked open, and no jump to the first page.
  const { rerender } = render(view(null));
  const nav = await screen.findByRole("button", { name: "Fine" });
  expect(nav.getAttribute("aria-current")).toBeNull();
  expect(screen.queryByText("Fine page")).toBeNull();
  expect(screen.queryByRole("button", { name: "Back to settings" })).toBeNull();
  expect(opened).toEqual([]);

  fireEvent.click(nav);
  expect(opened).toEqual([{ page: "fine", path: null }]);
  rerender(view("fine"));
  expect(await screen.findByText("Fine page")).toBeTruthy();
  expect(document.activeElement?.textContent).toBe("Fine");

  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Back to settings" })));
  expect(opened.at(-1)).toEqual({ page: null, path: null });
  rerender(view(null));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Fine" }));
});

// A host with two pages, where the palette's key is Mod+K and the open page follows `open`.
function searchable() {
  const opened: { page: string | null }[] = [];
  const app = {
    overlays: {
      open: (_id: string, props: { page: string | null }) => opened.push(props),
      close() {},
    },
    formatKeybinding: () => "Ctrl+K",
    keybindings: (id: string) => (id === "core.palette" ? ["Mod+K"] : []),
  } as unknown as AppApi;
  const pages: Contributed<"settings">[] = [
    {
      id: "one",
      title: "One",
      order: 1,
      pluginId: "a",
      component: () => <input aria-label="Recorder" data-records-keys />,
    },
    {
      id: "two",
      title: "Two",
      order: 2,
      pluginId: "a",
      sections: [
        { title: "Privacy", keywords: ["lock"] },
        { title: "Not here", keywords: ["lock"], when: () => false },
      ],
      component: () => <SettingsSection title="Privacy">Locks</SettingsSection>,
    },
    {
      id: "listed",
      title: "Listed",
      order: 3,
      pluginId: "a",
      // What the page lists from data, asked when the search runs.
      sections: () => [{ title: "Templates" }],
      component: () => <div data-settings-section="Templates">A row</div>,
    },
  ];
  const host = {
    app,
    appFor: () => app,
    contributions: { list: () => pages, subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  const view = (page: string) => (
    <HostProvider host={host}>
      <SettingsShell close={() => {}} props={{ page }} />
    </HostProvider>
  );
  return { opened, view };
}

test("the command palette's key focuses the search, except in a field recording a shortcut", async () => {
  const { view } = searchable();
  render(view("one"));
  const search = await screen.findByRole("searchbox", { name: "Search settings" });
  const reached: string[] = [];
  const onKey = (event: KeyboardEvent) => reached.push(event.key);
  window.addEventListener("keydown", onKey);
  try {
    const recorder = screen.getByRole("textbox", { name: "Recorder" });
    act(() => recorder.focus());
    fireEvent.keyDown(recorder, { key: "k", code: "KeyK", ctrlKey: true });
    expect(document.activeElement).toBe(recorder);
    expect(reached).toEqual(["k"]);

    // Elsewhere the host never sees it, so the palette does not replace the settings.
    const nav = screen.getByRole("button", { name: "Two" });
    act(() => nav.focus());
    expect(fireEvent.keyDown(nav, { key: "k", code: "KeyK", ctrlKey: true })).toBe(false);
    expect(document.activeElement).toBe(search);
    expect(reached).toEqual(["k"]);
  } finally {
    window.removeEventListener("keydown", onKey);
  }
});

test("a section found by the search opens its page and is scrolled to", async () => {
  const { opened, view } = searchable();
  const scrolled: (string | null)[] = [];
  const scroll = spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
    this: Element,
  ) {
    scrolled.push(this.getAttribute("data-settings-section"));
  });
  try {
    const { rerender } = render(view("one"));
    const search = await screen.findByRole("searchbox", { name: "Search settings" });
    fireEvent.change(search, { target: { value: "lock" } });
    expect(screen.queryByRole("button", { name: "Not here" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Privacy" }));
    expect(opened.at(-1)?.page).toBe("two");
    expect(scrolled).toEqual([]);
    rerender(view("two"));
    expect(scrolled).toEqual(["Privacy"]);
    // Again, with its page open.
    fireEvent.click(screen.getByRole("button", { name: "Privacy" }));
    expect(scrolled).toEqual(["Privacy", "Privacy"]);
  } finally {
    scroll.mockRestore();
  }
});

test("a page's sections can come from data, and their rows are scrolled to", async () => {
  const { opened, view } = searchable();
  const scrolled: (string | null)[] = [];
  const scroll = spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
    this: Element,
  ) {
    scrolled.push(this.getAttribute("data-settings-section"));
  });
  try {
    const { rerender } = render(view("one"));
    const search = await screen.findByRole("searchbox", { name: "Search settings" });
    fireEvent.change(search, { target: { value: "templates" } });
    expect(screen.getByRole("list", { name: "Listed sections" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Templates" }));
    expect(opened.at(-1)?.page).toBe("listed");
    rerender(view("listed"));
    expect(scrolled).toEqual(["Templates"]);
  } finally {
    scroll.mockRestore();
  }
});

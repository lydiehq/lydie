// A settings page another plugin contributed: it sees its own plugin's app, and a crash stays in
// the page while the navigation keeps working.
import { afterEach, expect, spyOn, test } from "bun:test";

import { HostProvider, useApp } from "@lydie/plugin-api";
import type { AppApi, Contributed, HostBridge } from "@lydie/plugin-api";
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

import { afterEach, describe, expect, test } from "bun:test";

import type { AppApi } from "@lydie/plugin-api";

import { applyPreferences, PREFS } from "./preferences.ts";

// The parts of AppApi that applyPreferences uses.
function fakeApp() {
  const values = new Map<string, unknown>();
  const listeners = new Map<string, Set<() => void>>();
  const schemes: string[] = [];
  const app = {
    storage: {
      get: <T>(key: string) => (values.get(key) as T | undefined) ?? null,
      set(key: string, value: unknown) {
        values.set(key, value);
        for (const fn of listeners.get(key) ?? []) fn();
      },
      subscribe(key: string, fn: () => void) {
        const set = listeners.get(key) ?? new Set();
        set.add(fn);
        listeners.set(key, set);
        return () => set.delete(fn);
      },
    },
    setColorScheme: (scheme: string) => schemes.push(scheme),
  } as unknown as AppApi;
  return { app, schemes };
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-reduce-motion");
  document.documentElement.removeAttribute("data-editor-font");
  document.documentElement.style.removeProperty("--editor-font-size");
  document.documentElement.style.removeProperty("--page-text-width");
});

describe("applyPreferences", () => {
  test("the theme sets .dark on <html> and tells the shell, now and on change", () => {
    const { app, schemes } = fakeApp();
    app.storage.set(PREFS.theme, "dark");
    stops.push(applyPreferences(app));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(schemes).toEqual(["dark"]);

    app.storage.set(PREFS.theme, "light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.classList.contains("system")).toBe(false);
    expect(schemes.at(-1)).toBe("light");

    app.storage.set(PREFS.theme, "system");
    expect(document.documentElement.classList.contains("system")).toBe(true);
    expect(schemes.at(-1)).toBe("system");
  });

  test("reduce motion marks <html>, now and on change", () => {
    const { app } = fakeApp();
    const root = document.documentElement;
    stops.push(applyPreferences(app));
    expect(root.hasAttribute("data-reduce-motion")).toBe(false);
    app.storage.set(PREFS.reduceMotion, true);
    expect(root.hasAttribute("data-reduce-motion")).toBe(true);
    app.storage.set(PREFS.reduceMotion, false);
    expect(root.hasAttribute("data-reduce-motion")).toBe(false);
  });

  test("the font size is set on <html>, except the stylesheet's own default of 16 px", () => {
    const { app } = fakeApp();
    const size = () => document.documentElement.style.getPropertyValue("--editor-font-size");
    stops.push(applyPreferences(app));
    expect(size()).toBe("");
    app.storage.set(PREFS.fontSize, 15);
    expect(size()).toBe("15px");
    app.storage.set(PREFS.fontSize, 16);
    expect(size()).toBe("");
  });

  test("the line width sets the text column in the document's rem, so it grows with the text", () => {
    const { app } = fakeApp();
    const width = () => document.documentElement.style.getPropertyValue("--page-text-width");
    stops.push(applyPreferences(app));
    expect(width()).toBe("");
    app.storage.set(PREFS.lineWidth, "wide");
    expect(width()).toBe("calc(var(--doc-rem) * 53)");
    app.storage.set(PREFS.lineWidth, "full");
    expect(width()).toBe("100%");
    app.storage.set(PREFS.lineWidth, "default");
    expect(width()).toBe("");
  });

  test("the font marks <html> for serif and mono, and choosing Default again removes it", () => {
    const { app } = fakeApp();
    const font = () => document.documentElement.getAttribute("data-editor-font");
    stops.push(applyPreferences(app));
    expect(font()).toBeNull();
    app.storage.set(PREFS.font, "serif");
    expect(font()).toBe("serif");
    app.storage.set(PREFS.font, "mono");
    expect(font()).toBe("mono");
    app.storage.set(PREFS.font, "sans");
    expect(font()).toBeNull();
  });

  test("defaults to light, even when the system is dark", () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes("dark"),
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList) as typeof window.matchMedia;
    try {
      const { app, schemes } = fakeApp();
      stops.push(applyPreferences(app));
      expect(document.documentElement.classList.contains("dark")).toBe(false);
      expect(schemes).toEqual(["light"]);
    } finally {
      window.matchMedia = original;
    }
  });
});

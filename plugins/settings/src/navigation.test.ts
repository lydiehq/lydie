import { describe, expect, test } from "bun:test";

import {
  groupPages,
  orderedPages,
  parseSettingsPath,
  resolvePage,
  searchSettings,
  settingsPath,
} from "./navigation.ts";
import type { PageEntry } from "./navigation.ts";
import { bindingOf, conflictsOf, isUsableBinding, normaliseBinding } from "./shortcuts.ts";

const page = (id: string, extra: Partial<PageEntry> = {}): PageEntry => ({
  id,
  title: id[0]!.toUpperCase() + id.slice(1),
  pluginId: "p",
  ...extra,
});

const pages = [
  page("about", { group: "App", order: 90 }),
  page("members", { group: "Workspace", order: 20, keywords: ["people", "roles"] }),
  page("shortcuts", { group: "Personal", order: 30, description: "Change the keys" }),
  page("general", { group: "Workspace", order: 10 }),
  page("plugins", { group: "App", order: 10 }),
  page("connections", {}),
  page("custom", { group: "Zebra" }),
];

describe("settings navigation", () => {
  test("groups pages in the fixed group order, then by order and title", () => {
    expect(groupPages(pages).map((g) => [g.title, g.pages.map((p) => p.id)])).toEqual([
      ["Workspace", ["general", "members"]],
      ["Personal", ["shortcuts"]],
      ["App", ["plugins", "about", "connections"]],
      ["Zebra", ["custom"]],
    ]);
  });

  test("search matches titles first, and descriptions, groups and keywords", () => {
    const found = (query: string) => searchSettings(pages, query).map((r) => r.page.id);
    expect(found("")).toEqual(orderedPages(pages).map((p) => p.id));
    expect(found("roles")).toEqual(["members"]);
    expect(found("keys")).toEqual(["shortcuts"]);
    expect(found("app")).toEqual(["plugins", "about"]);
    expect(found("nothing here")).toEqual([]);
  });

  test("search finds sections by title and keywords, under their page", () => {
    const withSections = [
      page("general", {
        order: 10,
        sections: [{ title: "Appearance", keywords: ["theme"] }, { title: "Privacy" }],
      }),
      page("links", { order: 20, sections: [{ title: "Links in files", keywords: ["theme"] }] }),
      page("policy", { order: 30, keywords: ["privacy"] }),
    ];
    const found = (query: string) =>
      searchSettings(withSections, query).map((r) => [
        r.page.id,
        r.sections.map((s) => s.title),
        r.open?.title ?? null,
      ]);
    // A section's title before a page's keyword; Enter opens the section.
    expect(found("privacy")).toEqual([
      ["general", ["Privacy"], "Privacy"],
      ["policy", [], null],
    ]);
    expect(found("theme")).toEqual([
      ["general", ["Appearance"], "Appearance"],
      ["links", ["Links in files"], "Links in files"],
    ]);
    // With its page's title; the page's title alone lists no sections.
    expect(found("general theme")).toEqual([["general", ["Appearance"], "Appearance"]]);
    expect(found("general")).toEqual([["general", [], null]]);
    // A page with the title wins over its section.
    expect(found("links")).toEqual([["links", ["Links in files"], null]]);
    expect(found("")[0]).toEqual(["general", [], null]);
  });

  test("an unknown or missing page id falls back to the first page", () => {
    expect(resolvePage(pages, "members")?.id).toBe("members");
    expect(resolvePage(pages, "gone")?.id).toBe("general");
    expect(resolvePage(pages, null)?.id).toBe("general");
    expect(resolvePage([], "x")).toBeNull();
  });

  test("parses and builds deep links below the app's base", () => {
    expect(parseSettingsPath("settings")).toEqual({ page: null, path: null });
    expect(parseSettingsPath("settings/team/")).toEqual({ page: "team", path: null });
    expect(parseSettingsPath("settings/team/members/u%201")).toEqual({
      page: "team",
      path: "members/u 1",
    });
    expect(parseSettingsPath("")).toBeNull();
    expect(parseSettingsPath("s/token")).toBeNull();
    expect(parseSettingsPath("p/files/settings")).toBeNull();
    expect(parseSettingsPath("settings/%E0%A4%A")).toBeNull();
    expect(settingsPath("team", "members/u 1")).toBe("settings/team/members/u%201");
    expect(settingsPath("general", null)).toBe("settings/general");
    expect(settingsPath(null, null)).toBe("settings");
  });
});

describe("shortcut recording", () => {
  const key = (k: Partial<KeyboardEvent>) =>
    ({
      key: "",
      code: "",
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...k,
    }) as KeyboardEvent;

  test("records keys as bindings", () => {
    expect(bindingOf(key({ key: "k", code: "KeyK", metaKey: true }), true)).toBe("Mod+K");
    expect(bindingOf(key({ key: "K", code: "KeyK", ctrlKey: true, shiftKey: true }), false)).toBe(
      "Mod+Shift+K",
    );
    expect(bindingOf(key({ key: "Meta", code: "MetaLeft", metaKey: true }), true)).toBeNull();
    expect(bindingOf(key({ key: "F2", code: "F2" }), true)).toBe("F2");
  });

  test("finds commands already using a binding, in any spelling", () => {
    const commands = [
      {
        id: "a",
        title: "A",
        group: null,
        keybindings: ["Mod+Shift+K"],
        bindable: true,
        source: "plugin",
        scope: null,
        enabled: true,
      },
      {
        id: "b",
        title: "B",
        group: null,
        keybindings: ["Mod+B"],
        bindable: true,
        source: "plugin",
        scope: null,
        enabled: true,
      },
    ] as const;
    expect(conflictsOf([...commands], "Shift+Mod+k", "b").map((c) => c.id)).toEqual(["a"]);
    expect(conflictsOf([...commands], "Mod+Shift+K", "a")).toEqual([]);
    expect(normaliseBinding("mod+shift+k")).toBe(normaliseBinding("Shift+Mod+K"));
  });

  test("bare characters are not usable bindings", () => {
    expect(isUsableBinding("K")).toBe(false);
    expect(isUsableBinding("F2")).toBe(true);
    expect(isUsableBinding("Alt+K")).toBe(true);
  });
});

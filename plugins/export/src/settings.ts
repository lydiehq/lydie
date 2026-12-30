// What the export dialog was last set to, per device: the next export and "Print" start from it.
import type { PluginStorage } from "@lydie/plugin-api";

import type { Paper } from "./document.ts";

export type Format = "pdf" | "html" | "markdown";

export type Settings = {
  format: Format;
  paper: Paper;
  title: boolean;
  pageNumbers: boolean;
};

const KEY = "settings";
// The properties shown for pages of one collection ("page": pages outside any).
const propertiesKey = (collectionId: string | null) => `properties:${collectionId ?? "page"}`;

// Letter where it is the everyday paper, A4 everywhere else.
export function regionPaper(locale: string): Paper {
  const region = /[-_]([A-Za-z]{2})\b/.exec(locale)?.[1]?.toUpperCase();
  return region && ["US", "CA", "MX", "PH", "CL", "CO", "VE"].includes(region) ? "letter" : "a4";
}

export function loadSettings(storage: PluginStorage, locale: string): Settings {
  const saved = storage.get<Partial<Settings>>(KEY) ?? {};
  return {
    format: saved.format === "html" || saved.format === "markdown" ? saved.format : "pdf",
    paper: saved.paper === "a4" || saved.paper === "letter" ? saved.paper : regionPaper(locale),
    title: saved.title !== false,
    pageNumbers: saved.pageNumbers === true,
  };
}

export function saveSettings(storage: PluginStorage, settings: Settings): void {
  storage.set(KEY, settings);
}

// None until the person picks some: what is under a page's title in the app is mostly for its
// author, not for whoever is sent the page.
export function loadProperties(storage: PluginStorage, collectionId: string | null): string[] {
  const saved = storage.get<unknown>(propertiesKey(collectionId));
  return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
}

export function saveProperties(
  storage: PluginStorage,
  collectionId: string | null,
  ids: readonly string[],
): void {
  storage.set(propertiesKey(collectionId), ids);
}

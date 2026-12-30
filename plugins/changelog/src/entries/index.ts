// The changelog's entries, also read by lydie.co/changelog. One file per entry,
// `<yyyy-mm-dd>-<slug>.ts`, listed here.
import type { ChangelogEntry, ChangelogImage } from "../types.ts";
import { lydieV2 } from "./2026-11-15-lydie-v2.ts";
import { chartsAndCsv } from "./2026-11-22-charts-and-csv.ts";
import { buttonsAndAutomations } from "./2026-11-30-buttons-and-automations.ts";
import { filesInPages } from "./2026-11-30-files-in-pages.ts";
import { moveInFromNotion } from "./2026-11-30-move-in-from-notion.ts";
import { windowsAndLinux } from "./2026-12-02-windows-and-linux.ts";
import { collectionTemplates } from "./2026-12-05-collection-templates.ts";
import { pageIconsAndCovers } from "./2026-12-05-page-icons-and-covers.ts";
import { signedMacApp } from "./2026-12-07-signed-mac-app.ts";
import { arrangeYourPages } from "./2026-12-14-arrange-your-pages.ts";
import { yourAccount } from "./2026-12-14-your-account.ts";
import { importFromEvernote } from "./2026-12-16-import-from-evernote.ts";
import { selectAnArea } from "./2026-12-19-select-an-area.ts";
import { updateFromTheSidebar } from "./2026-12-30-update-from-the-sidebar.ts";

// Newest first; entries on the same day keep the order listed here.
export const changelogEntries: readonly ChangelogEntry[] = [
  updateFromTheSidebar,
  selectAnArea,
  importFromEvernote,
  arrangeYourPages,
  yourAccount,
  signedMacApp,
  collectionTemplates,
  pageIconsAndCovers,
  windowsAndLinux,
  buttonsAndAutomations,
  moveInFromNotion,
  filesInPages,
  chartsAndCsv,
  lydieV2,
].sort((a, b) => b.date.localeCompare(a.date));

export const CHANGELOG_URL = "https://lydie.co/changelog";

// Splits text into plain runs and `code` spans.
export function segments(text: string): { text: string; code: boolean }[] {
  return text
    .split("`")
    .map((part, i) => ({ text: part, code: i % 2 === 1 }))
    .filter((part) => part.text !== "");
}

export function imageUrl({ src }: ChangelogImage): string {
  return typeof src === "string" ? src : src.src;
}

export type { ChangelogEntry, ChangelogImage, ChangelogSection } from "../types.ts";

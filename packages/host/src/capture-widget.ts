// What the app tells its extensions: the pages for the widgets (targets/widget/LydieWidget.swift) and
// the places for the share sheet.
import { jumpList } from "@lydie/contract";
import type { Document, Opened } from "@lydie/contract";
import type { SessionState, WorkspaceSummary } from "@lydie/sync";

import type { CaptureDestination } from "./capture-item.ts";

// Titles only: a widget's file is read outside the app, and on some screens without unlocking.
export type WidgetSnapshot = {
  titles: boolean;
  hosted: boolean;
  pages: { id: string; title: string }[];
};

// As many as the largest widget shows.
export const WIDGET_PAGES = 8;

type Page = Pick<Document, "id" | "title" | "deletedAt">;

export function widgetPages(
  opened: readonly Opened[],
  // The opened ones that are here, and those that changed last.
  known: readonly Page[],
  changed: readonly Page[],
): WidgetSnapshot["pages"] {
  const pages = new Map(
    [...changed, ...known].filter((page) => !page.deletedAt).map((page) => [page.id, page]),
  );
  const here = opened.filter(({ id }) => pages.has(id));
  return jumpList(here, [...pages.values()], WIDGET_PAGES).map((id) => ({
    id,
    title: pages.get(id)!.title.trim() || "Untitled",
  }));
}

export type ShareDestinations = { current: CaptureDestination; destinations: CaptureDestination[] };

const PHONE: CaptureDestination = { kind: "local" };

// `listed` is null when the server could not be asked: then what was known of this account stands.
export function shareDestinations(
  account: SessionState,
  listed: readonly WorkspaceSummary[] | null,
  before: ShareDestinations | null,
  // The hosted workspace that is open, if one is.
  openId: string | null,
): ShareDestinations {
  const userId = account.status === "signed-out" ? null : account.user.id;
  const hosted: CaptureDestination[] = !userId
    ? []
    : listed
      ? listed
          // A guest has no pages of their own.
          .filter(({ role }) => role !== "guest")
          .map(({ id, name }) => ({ kind: "hosted", workspaceId: id, userId, name }))
      : (before?.destinations ?? []).filter((d) => d.kind === "hosted" && d.userId === userId);
  const current = hosted.find((d) => d.kind === "hosted" && d.workspaceId === openId);
  return { current: current ?? PHONE, destinations: [PHONE, ...hosted] };
}

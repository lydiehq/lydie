import { docPath } from "@lydie/plugin-api";
import type { AppApi, OpenOptions } from "@lydie/plugin-api";

import { clearResolveCache, hasDoc, resolveTarget } from "./resolve.ts";
import { isExternalHref, newNoteTitle, openableUrl, pageOfAppUrl } from "./targets.ts";
import type { PageTarget } from "./targets.ts";

export type FollowTarget = { target: string; heading: string | null; blockId: string | null };

// Opens http, https and mailto links (as the desktop app's shell does); anything else, including
// app-internal schemes such as a person mention's `lydie:`, does nothing.
export function openExternal(href: string) {
  const url = openableUrl(href);
  if (url) window.open(url, "_blank", "noopener,noreferrer");
}

// Creates the note an unresolved link names, beside the linking note (where resolution looks
// first, so the link resolves to it).
export async function createNoteFor(app: AppApi, target: string, sourceId: string | null) {
  const source = sourceId
    ? (await app.backend.query("doc.get", { id: sourceId }))[0]?.document
    : undefined;
  const doc = await app.backend.ops.doc.create(
    {
      workspaceId: app.workspace.workspaceId,
      title: newNoteTitle(target),
      parentId: source?.parentId ?? null,
    },
    { scope: app.historyScope(), label: "Create linked note" },
  );
  clearResolveCache();
  return doc.id;
}

// Follows a link: resolves it (creating the note when it does not exist yet) and opens it. Links to
// a part of the same document scroll there when they open in place.
export async function follow(
  app: AppApi,
  link: FollowTarget,
  sourceId: string | null,
  mode: OpenOptions["mode"],
  scrollLocal?: (part: { heading: string | null; blockId: string | null }) => void,
) {
  const page = await pageOf(app, link, sourceId);
  if (!page) return openExternal(link.target);
  const { id, heading, blockId } = page;
  if (id === sourceId && (mode ?? "replace") === "replace" && scrollLocal) {
    scrollLocal({ heading, blockId });
    return;
  }
  app.open(docPath(id, { heading: heading ?? undefined, blockId: blockId ?? undefined }), {
    mode,
  });
}

// The page a link opens in the app. A URL opens here only when it is the web app's link to a page
// of this workspace; null: open it in the browser.
async function pageOf(
  app: AppApi,
  link: FollowTarget,
  sourceId: string | null,
): Promise<PageTarget | null> {
  if (isExternalHref(link.target)) {
    const page = pageOfAppUrl(link.target);
    return page && (await hasDoc(app.backend, page.id)) ? page : null;
  }
  const id =
    (await resolveTarget(app.backend, link.target, sourceId)) ??
    (await createNoteFor(app, link.target, sourceId));
  return { id, heading: link.heading, blockId: link.blockId };
}

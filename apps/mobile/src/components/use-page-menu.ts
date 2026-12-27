import { queries } from "@lydie/store";

import { useRunPageAction } from "@/components/use-page-actions";
import type { RunOptions } from "@/components/use-page-actions";
import { isFavorite, pageActions, pageLink } from "@/core/page-actions";
import type { PageAction, PageActionId } from "@/core/page-actions";
import { pageKind } from "@/core/page-kind";
import type { PageKind } from "@/core/page-kind";
import { useCore, useLive } from "@/core/react";
import { cloudUrl } from "@/core/session";

// Written out in full: Metro replaces it with the setting when it bundles.
const WEB_URL = cloudUrl(process.env.EXPO_PUBLIC_LYDIE_WEB_URL);

export const SYMBOLS = {
  open: { ios: "arrow.up.forward", android: "open_in_new" },
  "new-inside": { ios: "plus", android: "add" },
  rename: { ios: "pencil", android: "edit" },
  duplicate: { ios: "plus.square.on.square", android: "content_copy" },
  favorite: { ios: "star", android: "star" },
  move: { ios: "folder", android: "folder" },
  "copy-link": { ios: "link", android: "link" },
  trash: { ios: "trash", android: "delete" },
} as const satisfies Record<PageActionId, { ios: string; android: string }>;

type Page = { id: string; title: string };

// What a page offers, and doing it. Reads nothing until `asked`; `actions` is null until it is known.
// Without a `kind` it is looked up.
export function usePageMenu(
  page: Page,
  kind: PageKind | undefined,
  asked: boolean,
  options?: RunOptions,
) {
  const { hosted, workspaceId } = useCore();
  const run = useRunPageAction(options);
  const access = useLive(asked && hosted ? queries.myAccess(page.id) : null);
  const favorites = useLive(asked ? queries.favorites(workspaceId) : null);
  const workspace = useLive(asked && hosted ? queries.workspace(workspaceId) : null).data[0];
  const link = workspace ? pageLink(WEB_URL, workspace, page) : null;
  const favorite = isFavorite(favorites.data, page.id);
  const unknown = asked && !kind;
  const found = useLive(unknown ? queries.getDoc(page.id, { includeBody: false }) : null).data[0];
  const collections = useLive(unknown ? queries.databases(workspaceId) : null);
  const known =
    kind ?? (found && !collections.isLoading ? pageKind(collections.data, found.document) : null);
  const actions: PageAction[] | null =
    asked && known
      ? pageActions({
          kind: known,
          hosted: hosted !== null,
          level: access.isLoading ? undefined : (access.data[0]?.level ?? null),
          favorite,
          link: link !== null,
        })
      : null;
  const choose = (id: PageActionId) => run(id, page, { favorite, link });
  return { actions, favorite, choose };
}

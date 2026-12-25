import { queries } from "@lydie/store";
import { Link } from "expo-router";
import type { LinkMenuActionProps } from "expo-router";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Platform } from "react-native";

import { useOpenPage } from "@/components/use-open-page";
import { useRunPageAction } from "@/components/use-page-actions";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { isFavorite, pageActions, pageLink } from "@/core/page-actions";
import type { PageAction, PageActionId } from "@/core/page-actions";
import { pageKind } from "@/core/page-kind";
import type { PageKind } from "@/core/page-kind";
import { useCore, useLive } from "@/core/react";
import { cloudUrl } from "@/core/session";

// Written out in full: Metro replaces it with the setting when it bundles.
const WEB_URL = cloudUrl(process.env.EXPO_PUBLIC_LYDIE_WEB_URL);

const OPEN: PageAction = { id: "open", title: "Open" };
// What the probe calls the list's own action.
const EXTRA = "extra";

const SYMBOLS: Record<PageActionId, LinkMenuActionProps["icon"]> = {
  open: "arrow.up.forward",
  "new-inside": "plus",
  rename: "pencil",
  duplicate: "plus.square.on.square",
  favorite: "star",
  move: "folder",
  "copy-link": "link",
  trash: "trash",
};

export type ExtraAction = {
  title: string;
  icon: LinkMenuActionProps["icon"];
  onPress: () => void;
};

type Props = {
  page: { id: string; title: string };
  // Left out where the list does not know: it is looked up as the row is pressed.
  kind?: PageKind;
  // One more action, which belongs to the list and not to the page.
  extra?: ExtraAction;
  // The row, which calls `onHold` as it is pressed and opens the page itself. Link hands its child
  // props of its own (a style, a press); the row leaves them alone.
  children: (onHold: () => void) => ReactElement;
};

// The system's context menu on a row (iOS; elsewhere the row alone).
export function PageMenu({ page, kind, extra, children }: Props) {
  const { hosted, workspaceId } = useCore();
  const { hrefOf } = useOpenPage();
  const run = useRunPageAction();
  // Each action is a native view and what it depends on a query, so a row has them from its first
  // press on: long before a hold becomes a menu.
  const [held, setHeld] = useState(false);
  const access = useLive(held && hosted ? queries.myAccess(page.id) : null);
  const favorites = useLive(held ? queries.favorites(workspaceId) : null);
  const workspace = useLive(held && hosted ? queries.workspace(workspaceId) : null).data[0];
  const link = workspace ? pageLink(WEB_URL, workspace, page) : null;
  const favorite = isFavorite(favorites.data, page.id);
  const unknown = held && !kind;
  const found = useLive(unknown ? queries.getDoc(page.id, { includeBody: false }) : null).data[0];
  const collections = useLive(unknown ? queries.databases(workspaceId) : null);
  const known =
    kind ?? (found && !collections.isLoading ? pageKind(collections.data, found.document) : null);
  const actions: PageAction[] =
    held && known
      ? pageActions({
          kind: known,
          hosted: hosted !== null,
          level: access.isLoading ? undefined : (access.data[0]?.level ?? null),
          favorite,
          link: link !== null,
        })
      : [OPEN];
  const choose = (id: PageActionId) => run(id, page, { favorite, link });
  const hold = () => setHeld(true);

  useEffect(() => {
    collectionProbeHooks()?.menu({
      pageId: page.id,
      actions: held && known ? [...actions.map((a) => a.id), ...(extra ? [EXTRA] : [])] : [],
      hold,
      run: (id) => (id === EXTRA ? extra?.onPress() : choose(id as PageActionId)),
    });
  });

  const row = children(hold);
  if (Platform.OS !== "ios") return row;
  const [first, ...rest] = actions;
  const item = ({ id, title }: PageAction) => (
    <Link.MenuAction
      key={id}
      title={title}
      icon={id === "favorite" && favorite ? "star.slash" : SYMBOLS[id]}
      destructive={id === "trash"}
      onPress={() => choose(id)}
    />
  );
  return (
    <Link href={hrefOf(page.id)} asChild>
      <Link.Trigger>{row}</Link.Trigger>
      <Link.Menu>
        {first ? item(first) : null}
        {extra ? (
          <Link.MenuAction title={extra.title} icon={extra.icon} onPress={extra.onPress} />
        ) : null}
        {rest.map(item)}
      </Link.Menu>
    </Link>
  );
}

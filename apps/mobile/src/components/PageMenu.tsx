import { queries } from "@lydie/store";
import { Link } from "expo-router";
import type { LinkMenuActionProps } from "expo-router";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Platform, View } from "react-native";

import { useOpenPage } from "@/components/use-open-page";
import { useRunPageAction } from "@/components/use-page-actions";
import { useScreenReader } from "@/components/use-screen-reader";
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
// The list's own action, to the probe and as an accessibility action.
const EXTRA = "extra";
const TOGGLE = "toggle";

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
  // What a screen reader says for the row. Default: the title.
  label?: string;
  // A row that opens and closes in its list.
  expanded?: boolean;
  onToggle?: () => void;
  // The row, which calls `onHold` as it is pressed and opens the page itself. Link hands its child
  // props of its own (a style, a press); the row leaves them alone.
  children: (onHold: () => void) => ReactElement;
};

// The system's context menu on a row (iOS; elsewhere the row alone).
export function PageMenu({ page, kind, extra, label, expanded, onToggle, children }: Props) {
  const { hosted, workspaceId } = useCore();
  const { hrefOf } = useOpenPage();
  const run = useRunPageAction();
  // Each action is a native view and what it depends on a query, so a row has them from its first
  // press on: long before a hold becomes a menu.
  const [held, setHeld] = useState(false);
  // Nothing is pressed before a screen reader offers a row's actions.
  const reader = useScreenReader();
  const described = held || reader;
  const access = useLive(described && hosted ? queries.myAccess(page.id) : null);
  const favorites = useLive(described ? queries.favorites(workspaceId) : null);
  const workspace = useLive(described && hosted ? queries.workspace(workspaceId) : null).data[0];
  const link = workspace ? pageLink(WEB_URL, workspace, page) : null;
  const favorite = isFavorite(favorites.data, page.id);
  const unknown = described && !kind;
  const found = useLive(unknown ? queries.getDoc(page.id, { includeBody: false }) : null).data[0];
  const collections = useLive(unknown ? queries.databases(workspaceId) : null);
  const known =
    kind ?? (found && !collections.isLoading ? pageKind(collections.data, found.document) : null);
  const actions: PageAction[] =
    described && known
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
  const toggles = expanded !== undefined && onToggle !== undefined;
  const spoken = [
    ...(toggles
      ? [{ name: TOGGLE, label: expanded ? "Hide pages inside" : "Show pages inside" }]
      : []),
    ...(extra ? [{ name: EXTRA, label: extra.title }] : []),
    ...actions.flatMap(({ id, title }) => (id === "open" ? [] : [{ name: id, label: title }])),
  ];
  const act = (name: string) => {
    if (name === TOGGLE) onToggle?.();
    else if (name === EXTRA) extra?.onPress();
    else choose(name as PageActionId);
  };
  // Native views, so only for a row that was pressed.
  const [first, ...rest] = held ? actions : [OPEN];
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
    // Link's own view has no size, and what is in it is missing from the accessibility tree. This one
    // speaks for the row, and hides the row's own elements.
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={label ?? page.title}
      accessibilityState={toggles ? { expanded } : undefined}
      accessibilityActions={spoken}
      onAccessibilityAction={({ nativeEvent }) => act(nativeEvent.actionName)}
      onAccessibilityTap={() => choose("open")}
    >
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
    </View>
  );
}

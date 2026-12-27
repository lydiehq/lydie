import { Link, useRouter } from "expo-router";
import type { LinkMenuActionProps } from "expo-router";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Platform, View } from "react-native";

import { SwipeRow } from "@/components/SwipeRow";
import type { SwipeAction } from "@/components/SwipeRow";
import { useOpenPage } from "@/components/use-open-page";
import { SYMBOLS, usePageMenu } from "@/components/use-page-menu";
import { useScreenReader } from "@/components/use-screen-reader";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import type { PageAction, PageActionId } from "@/core/page-actions";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

const OPEN: PageAction = { id: "open", title: "Open" };
// The list's own action, to the probe and as an accessibility action.
const EXTRA = "extra";
const TOGGLE = "toggle";
const SHEET = "sheet";
const UP = "up";
const DOWN = "down";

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
  // The most used actions under a swipe. Not on a screen that a swipe leaves.
  swipes?: boolean;
  // Moves the page one place up or down in its list.
  onStep?: (by: -1 | 1) => void;
  // The row, which calls `onHold` as it is pressed and opens the page itself. Link hands its child
  // props of its own (a style, a press); the row leaves them alone.
  children: (onHold: () => void) => ReactElement;
};

// The system's context menu on a row (iOS; elsewhere the row alone).
export function PageMenu({
  page,
  kind,
  extra,
  label,
  expanded,
  onToggle,
  swipes = false,
  onStep,
  children,
}: Props) {
  const router = useRouter();
  const { hrefOf } = useOpenPage();
  const { colors } = useTheme();
  // Each action is a native view and what it depends on a query, so a row has them from its first
  // press on: long before a hold becomes a menu.
  const [held, setHeld] = useState(false);
  // Nothing is pressed before a screen reader offers a row's actions.
  const reader = useScreenReader();
  const described = held || reader;
  const { actions: known, favorite, choose } = usePageMenu(page, kind, described);
  const actions = known ?? [OPEN];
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
    // Instead of dragging it there; "Move to…" is in the menu.
    ...(onStep && actions.some((action) => action.id === "move")
      ? [
          { name: UP, label: "Move up" },
          { name: DOWN, label: "Move down" },
        ]
      : []),
    ...actions.flatMap(({ id, title }) => (id === "open" ? [] : [{ name: id, label: title }])),
    // Not every service that uses these says it is on (Voice Control, Switch Control): before a row has
    // its own actions, the sheet that has them all.
    ...(described ? [] : [{ name: SHEET, label: "More actions" }]),
  ];
  const act = (name: string) => {
    if (name === TOGGLE) onToggle?.();
    else if (name === EXTRA) extra?.onPress();
    else if (name === UP) onStep?.(-1);
    else if (name === DOWN) onStep?.(1);
    else if (name === SHEET) router.push({ pathname: "/page-menu", params: { page: page.id } });
    else choose(name as PageActionId);
  };
  // Native views, so only for a row that was pressed.
  const [first, ...rest] = held ? actions : [OPEN];
  const item = ({ id, title }: PageAction) => (
    <Link.MenuAction
      key={id}
      title={title}
      icon={id === "favorite" && favorite ? "star.slash" : SYMBOLS[id].ios}
      destructive={id === "trash"}
      onPress={() => choose(id)}
    />
  );
  const linked = (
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
  // Before it is known what the person may do, all of it: a swipe begins with the press that asks.
  const offers = (id: PageActionId) => known === null || known.some((action) => action.id === id);
  const left: SwipeAction[] = [
    {
      id: "favorite",
      title: favorite ? "Unfavorite" : "Favorite",
      icon: favorite ? { ios: "star.slash", android: "star" } : SYMBOLS.favorite,
      color: colors.swipeFavorite,
      onPress: () => choose("favorite"),
    },
  ];
  const right: SwipeAction[] = [
    {
      id: "trash",
      title: "Trash",
      icon: SYMBOLS.trash,
      color: colors.swipeTrash,
      onPress: () => choose("trash"),
    },
    {
      id: "move",
      title: "Move",
      icon: SYMBOLS.move,
      color: colors.swipeMove,
      onPress: () => choose("move"),
    },
  ].filter((action) => offers(action.id as PageActionId));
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
      {swipes ? (
        <SwipeRow left={left} right={right}>
          {linked}
        </SwipeRow>
      ) : (
        linked
      )}
    </View>
  );
}

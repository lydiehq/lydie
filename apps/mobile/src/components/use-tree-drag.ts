import type { HomeScreen } from "@lydie/contract/screens";
import { queries } from "@lydie/store";
import * as Haptics from "expo-haptics";
import { useRef } from "react";
import type { FlatList, View } from "react-native";

import { ROW } from "@/components/RowSurface";
import { closeSwipedRow } from "@/components/SwipeRow";
import { TICK_MS, useHoldDrag } from "@/components/use-hold-drag";
import { edgePull } from "@/core/hold-drag";
import type { HomeItem, HomeRow } from "@/core/home";
import { useCore } from "@/core/react";
import { rowIn, subtreeIn, treeDrop } from "@/core/tree-drag";
import type { Spot, TreeDrop } from "@/core/tree-drag";

const EDGE = 80;
// Points a tick at the very edge.
const SPEED = 11;
// The search field and the buttons lie over the end of the list.
const BAR = 90;
// How long a page is held over a closed one before that opens.
const OPENS_MS = 700;

export type TreeDrag = {
  row: HomeRow;
  moving: ReadonlySet<string>;
  startX: number;
  drop: TreeDrop | null;
};

type Options = {
  items: readonly HomeItem[];
  dispatch: HomeScreen["dispatch"];
  // How much of the list the bar at the top lies over.
  header: number;
};

const sameDrop = (a: TreeDrop | null, b: TreeDrop | null) =>
  JSON.stringify(a) === JSON.stringify(b);

// Pages of the tree dragged to another place: the handlers go on each cell of the list.
export function useTreeDrag({ items, dispatch, header }: Options) {
  const core = useCore();
  const list = useRef<FlatList<HomeItem>>(null);
  // Fills the screen as the list does; what is lifted is drawn in it.
  const frame = useRef<View>(null);
  // The first thing in the list: where that is says how far it is scrolled.
  const top = useRef<View>(null);
  const spots = useRef(new Map<string, Spot>());
  const content = useRef(0);
  const box = useRef({ x: 0, y: 0, height: 0, top: 0 });
  const rest = useRef({ id: "", ms: 0 });

  const measure = () => {
    frame.current?.measureInWindow((x, y, _, height) =>
      Object.assign(box.current, { x, y, height }),
    );
    top.current?.measureInWindow((_, y) => {
      box.current.top = y;
    });
  };
  const mayMove = (id: string) => {
    if (!core.hosted) return true;
    // Read since the finger went down (`preparePage`).
    const { data, isLoading } = core.live.get(queries.myAccess(id)).getSnapshot();
    const level = data[0]?.level;
    return !isLoading && level !== "view" && level !== "comment";
  };

  const { drag, position, handlers } = useHoldDrag<TreeDrag>({
    enabled: true,
    onTouch: measure,
    take(at) {
      const y = at.y - box.current.top;
      const item = items.find((each) => {
        const spot = spots.current.get(each.key);
        return spot !== undefined && y >= spot.y && y < spot.y + spot.height;
      });
      const found = item && rowIn(items, item.key);
      if (!found || !mayMove(found.row.id)) return null;
      closeSwipedRow();
      const { row } = found;
      return {
        held: { row, moving: subtreeIn(items, row.id), startX: at.x, drop: null },
        corner: { x: box.current.x + ROW.inset, y: box.current.top + spots.current.get(row.id)!.y },
      };
    },
    over(at, held) {
      const deeper = Math.round((at.x - held.startX) / ROW.indent);
      const y = at.y - box.current.top;
      const drop = treeDrop(items, spots.current, held.row.id, y, deeper);
      return sameDrop(drop, held.drop) ? held : { ...held, drop };
    },
    pull({ y }) {
      const { y: frameY, height, top: contentTop } = box.current;
      openResting();
      const by = edgePull(y - frameY - header, height - header - BAR, EDGE) * SPEED;
      if (by === 0) return false;
      const now = frameY - contentTop;
      const most = Math.max(-header, content.current - height + BAR);
      const to = Math.min(Math.max(now + by, Math.min(now, -header)), Math.max(now, most));
      if (to === now) return false;
      list.current?.scrollToOffset({ offset: to, animated: false });
      measure();
      return true;
    },
    frame: () => box.current,
    onDrop({ row, drop }) {
      if (!drop) return;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      const { parentId, beforeId = null, afterId = null, section } = drop;
      dispatch({
        type: "dropPage",
        page: row.id,
        // One list without a heading names no section.
        section: section || "documents",
        parent: parentId,
        before: beforeId,
        after: afterId,
      });
    },
  });

  function openResting() {
    const mark = drag?.drop?.mark;
    const id = mark?.kind === "into" ? mark.id : "";
    const now = rest.current;
    now.ms = id && id === now.id ? now.ms + TICK_MS : 0;
    now.id = id;
    if (now.ms < OPENS_MS) return;
    now.ms = 0;
    const found = rowIn(items, id)?.row;
    if (found?.entry.expanded === false) dispatch({ type: "togglePage", page: id });
  }

  const onCell = (key: string, spot: Spot) => void spots.current.set(key, spot);
  const onContent = (height: number) => {
    content.current = height;
  };
  return { drag, position, handlers, list, frame, top, onCell, onContent };
}

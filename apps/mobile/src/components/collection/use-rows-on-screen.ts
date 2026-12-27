import { useEffect, useRef, useState } from "react";

import type { CollectionList, CollectionListState } from "@/core/collection";
import { itemsOnScreen, listOffsets } from "@/core/collection-layout";
import type { ListHeights } from "@/core/collection-layout";

// Has a list read the rows around what its scroll view shows, and passes on which pages those are.
// `above`: what stands over the rows besides the page's head.
export function useRowsOnScreen(
  list: CollectionList,
  { items, rowAt }: Pick<CollectionListState, "items" | "rowAt">,
  heights: ListHeights,
  onRows: (ids: readonly string[]) => void,
  above = 0,
) {
  const [headHeight, setHeadHeight] = useState(0);
  const screen = useRef({ top: 0, height: 0 });
  const offsets = listOffsets(items, heights);
  const look = () => {
    const { top, height } = screen.current;
    const { start, end } = itemsOnScreen(offsets, top - headHeight - above, height);
    list.show(start, end);
    onRows(
      items
        .slice(start, end)
        .flatMap((item) => (item.kind === "row" ? (rowAt(item.position)?.id ?? []) : [])),
    );
  };
  useEffect(look);
  return {
    offsets,
    headHeight,
    setHeadHeight,
    onHeight(height: number) {
      screen.current.height = height;
      look();
    },
    onTop(top: number) {
      screen.current.top = top;
      look();
    },
  };
}

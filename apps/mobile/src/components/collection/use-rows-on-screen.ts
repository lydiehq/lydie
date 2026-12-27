import type { CollectionItem } from "@lydie/contract/screens";
import { useEffect, useRef, useState } from "react";

import type { Dispatch } from "@/components/collection/body-props";
import { itemsOnScreen, listOffsets } from "@/core/collection-layout";
import type { ListHeights } from "@/core/collection-layout";

// Says which items of a list its scroll view shows. `above`: what stands over the rows besides the
// page's head.
export function useRowsOnScreen(
  dispatch: Dispatch,
  items: readonly CollectionItem[],
  heights: ListHeights,
  above = 0,
) {
  const [headHeight, setHeadHeight] = useState(0);
  const screen = useRef({ top: 0, height: 0 });
  const offsets = listOffsets(items, heights);
  const look = () => {
    const { top, height } = screen.current;
    dispatch({ type: "showItems", ...itemsOnScreen(offsets, top - headHeight - above, height) });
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

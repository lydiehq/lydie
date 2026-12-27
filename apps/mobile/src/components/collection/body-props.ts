import type { BodyOf, CollectionBody, CollectionScreen } from "@lydie/contract/screens";
import type { ReactNode } from "react";

import type { PageKind } from "@/core/page-kind";

export type Dispatch = CollectionScreen["dispatch"];

// What every way to draw a collection is given.
export type BodyProps<K extends CollectionBody["kind"]> = {
  body: BodyOf<K>;
  viewId: string;
  canEdit: boolean;
  // What a page's menu offers.
  menu: PageKind;
  head: ReactNode;
  dispatch: Dispatch;
  onScrolled: (offset: number) => void;
};

// Which page of a collection is open in its panel (`PageSheet.tsx` hosts it). On its own, so the
// template banner, shown on ordinary pages too, does not load the panel with it.
import { createContext, use } from "react";

export type PeekActions = {
  open: (docId: string) => void;
  // Slides the panel out, as its × does.
  close: () => void;
};

export type Peek = PeekActions & {
  // The page open in the panel, or null.
  docId: string | null;
};

export const PeekContext = createContext<Peek | null>(null);
// The same actions, without the open page: what only opens and closes does not re-render when it
// changes.
export const PeekActionsContext = createContext<PeekActions | null>(null);

// The panel of this collection; null where there is no host (pages then open to the side).
export function usePeek(): Peek | null {
  return use(PeekContext);
}

export function usePeekActions(): PeekActions | null {
  return use(PeekActionsContext);
}

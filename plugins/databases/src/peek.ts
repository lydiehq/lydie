// Which page of a collection is open in its panel (`PageSheet.tsx` hosts it). On its own, so the
// template banner, shown on ordinary pages too, does not load the panel with it.
import { createContext, use } from "react";

export type Peek = {
  // The page open in the panel, or null.
  docId: string | null;
  open: (docId: string) => void;
  // Slides the panel out, as its × does.
  close: () => void;
};

export const PeekContext = createContext<Peek | null>(null);

// The panel of this collection; null where there is no host (pages then open to the side).
export function usePeek(): Peek | null {
  return use(PeekContext);
}

import type { Gaps } from "@lydie/plume/testing";

const NODE =
  "an adapter selects an object in a line as text; a view of prosemirror-view's selects the node (`src/lydie.test.ts`)";
const OTHER =
  "recordings are on an Apple keyboard; the chain is the one of Mod-Alt with the digit (`src/lydie.test.ts`)";

export const GAPS: Gaps = {
  "steps of chains: activateBlock › openNode (1)": NODE,
  "steps of chains: Mod-Enter › openNode (1)": NODE,
  ...Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((n) => [`keys: Ctrl-Shift-${n} (other)`, OTHER])),
  ...Object.fromEntries(
    [4, 5, 6].flatMap((n) =>
      ["switchList", "take"].map((each) => [
        `steps of chains: Ctrl-Shift-${n} (other) › ${each}`,
        OTHER,
      ]),
    ),
  ),
};

import type { Gaps } from "./coverage";

const ISOLATING = "applies beside a block that is `isolating`, and the standard schema has none";

export const GAPS: Gaps = {
  "built-ins: selectNodeBackward": ISOLATING,
  "built-ins: selectNodeForward": ISOLATING,
  "steps of chains: Backspace › selectNodeBackward": ISOLATING,
  "steps of chains: Delete › selectNodeForward": ISOLATING,
};

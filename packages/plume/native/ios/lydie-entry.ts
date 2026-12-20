// The engine with Lydie's schema and nodes, as apps/mobile/modules/plume/engine.ts builds it, for
// the proof's -lydie page and self-test. Callouts written folded ("> [!note]-") also fold here, as
// in test/open.ts, so the proof can draw a fold block before Lydie's preset folds anything.
import { schema } from "@lydie/markdown";

import { createHost, lydiePreset } from "../../src/index";
import type { BlockDefinition } from "../../src/index";

const preset = lydiePreset(schema);
const callout = preset.definitions.blocks.callout;
if (callout?.tier !== "container") throw new Error("proof: Lydie's preset has no callout");

const folding: BlockDefinition = {
  ...callout,
  folded: (node) => node.attrs.fold === "-",
  on: {
    ...callout.on,
    unfold:
      ({ pos }) =>
      (state, dispatch) => {
        dispatch?.(state.tr.setNodeAttribute(pos, "fold", "+"));
        return true;
      },
  },
};

(globalThis as { Plume?: unknown }).Plume = createHost({
  schema,
  preset: {
    ...preset,
    definitions: {
      ...preset.definitions,
      blocks: { ...preset.definitions.blocks, callout: folding },
    },
  },
});

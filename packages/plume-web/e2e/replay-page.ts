// What replay.ts drives: a recording opened in prosemirror-view, its steps other than keys
// and typing, and what the editor holds.
import { Selection } from "prosemirror-state";

import { waitingForComposition } from "../src/plugins";
import type { Recorded, RunsOf } from "../test/recordings";
import { webDriver } from "../test/web";
import type { Step } from "../test/web";

// The runs of the recordings this page is asked to open.
let runsOf: RunsOf;
let web: ReturnType<typeof webDriver> | null = null;
let clock = Date.UTC(2026, 0, 1);
let handled = false;
Date.now = () => clock;

addEventListener("keydown", (event) => (handled = event.defaultPrevented));

const page = {
  open(script: Recorded, run: number) {
    web?.destroy();
    const { schema, preset } = runsOf(script)[run]!;
    web = webDriver(schema, schema.nodeFromJSON(script.doc), preset);
    web.view.focus();
  },
  // A second apart, so each step is its own undo step.
  tick: () => void (clock += 1000),
  run: (step: Step) => web!.run(step).then(() => web!.view.focus()),
  // Whether the editor took the last key; one it left is the browser's.
  handled: () => handled,
  select(json: unknown) {
    const { state } = web!.view;
    web!.view.dispatch(state.tr.setSelection(Selection.fromJSON(state.doc, json as never)));
  },
  // An input method where no driver has one: its events around the browser's own edits.
  compose(texts: string[]) {
    const { dom } = web!.view;
    dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    let held = "";
    for (const text of texts) {
      for (let i = 0; i < held.length; i++)
        getSelection()!.modify("extend", "backward", "character");
      document.execCommand("insertText", false, text);
      held = text;
    }
    dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: held }));
  },
  outcome: () => JSON.stringify(web!.outcome()),
  settled: () => !web!.view.composing && !waitingForComposition(web!.view),
};

export type ReplayPage = typeof page;

export function installReplay(runs: RunsOf) {
  runsOf = runs;
  Object.assign(window, { replay: page });
}

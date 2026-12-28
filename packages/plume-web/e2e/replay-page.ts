// What replay.ts drives: a recording opened in prosemirror-view, its steps other than keys
// and typing, and what the editor holds.
import type { Node as PMNode } from "prosemirror-model";
import { Selection } from "prosemirror-state";

import { waitingForComposition } from "../src/plugins";
import type { Recorded, Run, RunsOf } from "../test/recordings";
import { driverOf, webDriver } from "../test/web";
import type { At, Mounted, Step } from "../test/web";

// The runs of the recordings this page is asked to open.
let runsOf: RunsOf;
// An editor other than Plume's own (createEditor).
type Mount = (doc: PMNode, run: Run) => Promise<Mounted>;
let mount: Mount | null = null;
let web: ReturnType<typeof webDriver> | null = null;
let clock = Date.UTC(2026, 0, 1);
let handled = false;
Date.now = () => clock;

addEventListener("keydown", (event) => (handled = event.defaultPrevented));

const page = {
  async open(script: Recorded, index: number) {
    web?.destroy();
    web = null;
    const run = runsOf(script)[index]!;
    const { schema, preset } = run;
    const doc = schema.nodeFromJSON(script.doc);
    web = mount ? driverOf(await mount(doc, run)) : webDriver(schema, doc, preset);
    web.view.focus();
  },
  // A second apart, so each step is its own undo step.
  tick: () => void (clock += 1000),
  run: (step: Step) => web!.run(step).then(() => web!.view.composing || web!.view.focus()),
  // Whether the editor took the last key; one it left is the browser's.
  handled: () => handled,
  select(json: unknown) {
    const { state } = web!.view;
    web!.view.dispatch(state.tr.setSelection(Selection.fromJSON(state.doc, json as never)));
  },
  // Two places as an input method counts them: in the page's text, as the browser copies it.
  textOffsets(places: At[]): number[] {
    const { view, posAt } = web!;
    const selection = getSelection()!;
    const held = [selection.anchorNode, selection.anchorOffset, selection.focusNode] as const;
    const { focusOffset } = selection;
    const offsets = places.map((place) => {
      const { node, offset } = view.domAtPos(posAt(place));
      selection.setBaseAndExtent(view.dom, 0, node, offset);
      return selection.toString().length;
    });
    selection.setBaseAndExtent(held[0]!, held[1], held[2]!, focusOffset);
    return offsets;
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
  // Goes on from the engine's document and selection, after a difference that is known.
  adopt(outcome: { doc: unknown; selection: unknown }) {
    const { view } = web!;
    const { schema } = view.state;
    const doc = schema.nodeFromJSON(outcome.doc);
    const all = view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content);
    view.dispatch(all.setMeta("addToHistory", false).setMeta("preventAutolink", true));
    try {
      page.select(outcome.selection);
    } catch {
      // A kind of selection this editor does not have: the next step makes its own.
    }
    view.focus();
  },
  outcome: () => JSON.stringify(web!.outcome()),
  settled: () => !web!.view.composing && !waitingForComposition(web!.view),
};

export type ReplayPage = typeof page;

export function installReplay(runs: RunsOf, own?: Mount) {
  runsOf = runs;
  mount = own ?? null;
  Object.assign(window, { replay: page });
}

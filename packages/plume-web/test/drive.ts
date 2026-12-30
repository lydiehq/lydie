import { Session } from "@lydie/plume";
import type { Intent, Point, Preset } from "@lydie/plume";
import { expectInStep, ReferenceView } from "@lydie/plume/testing";
import type { Node as PMNode, Schema } from "prosemirror-model";
import { Step as PMStep } from "prosemirror-transform";

import { codePoints, resolveAt } from "./web";
import type { Driver } from "./web";

type Loose = Intent extends infer T ? (T extends unknown ? Omit<T, "rev" | "seq"> : never) : never;

// The Session as an adapter drives it: through Plume's reference view, which changes text
// inside a block itself and applies the patches, and is checked against the engine each step.
export function sessionDriver(schema: Schema, doc: PMNode, preset: Preset): Driver {
  const session = new Session({ ...preset, schema, doc, mac: true });
  const view = new ReferenceView(session);
  let format = session.snapshot().format;
  const send = (intent: Loose) => {
    const update = view.send(intent);
    if (update.reset) throw new Error("session lost track of the driver");
    format = update.format;
  };
  const edit = (text: string, composing = false) => {
    const { anchor, head } = view.selection!;
    const inside = anchor.block === head.block && view.block(head.block).kind === "text";
    if (inside) {
      const [from, to] = anchor.offset <= head.offset ? [anchor, head] : [head, anchor];
      format = view.type(text, from, to, composing).format;
    } else send({ type: "edit", from: anchor, to: head, text, applied: false, composing });
  };
  return {
    async run(step) {
      if ("type" in step) for (const char of codePoints(step.type)) edit(char);
      else if ("compose" in step) {
        for (const char of codePoints(step.compose)) edit(char, true);
        send({ type: "compositionEnd" });
      } else if ("wait" in step) {
        // The harness's clock goes on between steps.
      } else if ("composed" in step) {
        for (const text of step.composed) {
          const range = view.last?.composing;
          if (!range) edit(text, true);
          else {
            const { block, from, to } = range;
            format = view.type(text, { block, offset: from }, { block, offset: to }, true).format;
          }
        }
        if (!step.open) send({ type: "compositionEnd" });
      } else if ("replace" in step) {
        const [from, to] = step.replace.map((at) => resolveAt(view.blocks, at)) as [Point, Point];
        const { block, offset } = resolveAt(view.blocks, step.caret);
        const caret = { block, offset };
        const update = view.type(step.text, from, to, false, { anchor: caret, head: caret });
        format = update.format;
      } else if ("key" in step) {
        const { key, times = 1 } = step;
        for (let time = 1; time < times; time++) send({ type: "key", key });
        if (key === "Enter") send({ type: "split" });
        else if (key === "Shift-Enter") send({ type: "lineBreak" });
        else if (key === "Backspace" || key === "Delete")
          send({
            type: "delete",
            direction: key === "Backspace" ? "backward" : "forward",
            unit: "character",
          });
        else send({ type: "key", key });
      } else if ("command" in step) send({ type: "command", name: step.command, args: step.args });
      else if ("select" in step) {
        const anchor = resolveAt(view.blocks, step.select);
        const head = step.to ? resolveAt(view.blocks, step.to) : anchor;
        send({ type: "select", anchor, head, ...(step.blocks ? { blocks: true } : {}) });
      } else if ("event" in step) {
        const block = view.blocks.at(step.at)!;
        const key =
          step.container === undefined ? block.key : block.containers[step.container]!.key;
        send({ type: "event", key, name: step.event });
      } else if ("remote" in step) {
        const tr = session.state.tr;
        for (const json of step.remote) tr.step(PMStep.fromJSON(schema, json));
        const made = step.undoable === false ? tr.setMeta("addToHistory", false) : tr;
        ({ format } = session.transact(made));
      } else if ("html" in step) send({ type: "paste", text: step.text, html: step.html });
      else send({ type: "paste", text: step.paste });
      expectInStep(session, view);
    },
    outcome: () => ({
      doc: session.state.doc.toJSON(),
      selection: session.state.selection.toJSON(),
      format,
    }),
    destroy: () => view.destroy(),
  };
}

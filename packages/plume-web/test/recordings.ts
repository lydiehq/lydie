// @lydie/plume's conformance recordings as the drivers take them.
import type { Preset } from "@lydie/plume";
import type { Suite } from "@lydie/plume/testing/conformance";
import type { Schema } from "prosemirror-model";

import type { Step } from "./web";

type Json = Record<string, unknown>;
export type Recorded = {
  name: string;
  schema: string;
  preset: Parameters<Suite[string]["preset"]>[0];
  differs?: string;
  doc: Json;
  start: { blocks: (Json | string)[] };
  steps: (Json & { expect: { blocks: (Json | string)[] } })[];
};

// The recording's steps as the drivers take them, or null when prosemirror-view has no part in
// one. A block named by id is found by its place in what the view held before the step. `more`: also
// whole blocks selected and HTML pasted, for an editor that has its own way of both. `ime`: also
// compositions that go on over several steps and autocorrections, for a real input method.
export function stepsOf(script: Recorded, more = false, ime = false): Step[] | null {
  let held = new Map<string, Json>();
  const order = (blocks: (Json | string)[]) => {
    const list = blocks.map((block) => (typeof block === "string" ? held.get(block)! : block));
    held = new Map(list.map((block) => [block.key as string, block]));
    return list.map((block) => block.key as string);
  };
  let keys = order(script.start.blocks);
  const steps: Step[] = [];
  for (const recorded of script.steps) {
    const at = (point: Json): [number, number] => [
      keys.indexOf(point.block as string),
      point.offset as number,
    ];
    // Decorations change no document or selection: nothing for prosemirror-view to do.
    if (recorded.do === "decorate") {
      keys = order(recorded.expect.blocks);
      continue;
    }
    const step = ((): Step | null => {
      if (recorded.do === "type") return { type: recorded.text as string };
      if (recorded.do === "compose" && recorded.open)
        return ime ? { composed: recorded.texts as string[], open: true } : null;
      if (recorded.do === "compose" && recorded.texts)
        return { composed: recorded.texts as string[] };
      if (recorded.do === "replace" && ime) {
        const { head } = recorded.selection as { head: Json };
        return {
          replace: [at(recorded.from as Json), at(recorded.to as Json)],
          text: recorded.text as string,
          caret: at(head),
        };
      }
      if (recorded.do === "compose") return { compose: recorded.text as string };
      if (recorded.do === "wait") return { wait: recorded.ms as number };
      if (recorded.do === "remote")
        return {
          remote: recorded.steps as unknown[],
          ...(recorded.undoable === false ? { undoable: false } : {}),
        };
      if (recorded.do !== "intent") return null;
      const intent = recorded.intent as Json;
      switch (intent.type) {
        case "split":
          return { key: "Enter" };
        case "lineBreak":
          return { key: "Shift-Enter" };
        case "delete":
          return intent.unit === "character"
            ? { key: intent.direction === "backward" ? "Backspace" : "Delete" }
            : null;
        case "key":
          return { key: intent.key as string, times: (recorded.times as number | undefined) ?? 1 };
        case "command":
          return intent.block ? null : { command: intent.name as string, args: intent.args };
        case "select":
          if (intent.blocks && !more) return null;
          return {
            select: at(intent.anchor as Json),
            to: at(intent.head as Json),
            ...(intent.blocks ? { blocks: true } : {}),
          };
        case "paste":
          if (intent.fragment !== undefined) return null;
          if (intent.html === undefined) return { paste: intent.text as string };
          return more ? { html: intent.html as string, text: intent.text as string } : null;
        case "event": {
          // The taps plainViews draws a button for.
          if (intent.name !== "unfold" && intent.name !== "toggle") return null;
          const target = intent.key as string;
          const at = keys.indexOf(target);
          if (at >= 0) return { event: intent.name, at };
          for (const [index, key] of keys.entries()) {
            const containers = (held.get(key)!.containers as Json[]).map((c) => c.key);
            const container = containers.indexOf(target);
            if (container >= 0) return { event: intent.name, at: index, container };
          }
          return null;
        }
        default:
          return null;
      }
    })();
    if (!step) return null;
    steps.push(step);
    keys = order(recorded.expect.blocks);
  }
  return steps;
}

export type Run = { name: string; schema: Schema; preset: Preset };
// The schemas a recording runs on, each with the preset it asks for.
export type RunsOf = (script: Recorded) => Run[];

export const runIn =
  (suite: Suite): RunsOf =>
  (script) => {
    const { schema, preset } = suite[script.schema]!;
    return [{ name: script.schema, schema, preset: preset(script.preset) }];
  };

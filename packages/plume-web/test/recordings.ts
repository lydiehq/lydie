// @lydie/plume's conformance recordings as the drivers take them.
import { schema as lydieSchema } from "@lydie/markdown";
import { hostedSchema } from "@lydie/markdown/hosted-schema";
import { lydiePreset, standardPreset, standardSchema } from "@lydie/plume";
import type { Preset } from "@lydie/plume";
import type { Schema } from "prosemirror-model";

import type { Step } from "./web";

type Json = Record<string, unknown>;
export type Recorded = {
  name: string;
  schema: "standard" | "lydie" | "hosted";
  preset: { tables?: "grid"; fold?: "editor" };
  differs?: string;
  doc: Json;
  start: { blocks: (Json | string)[] };
  steps: (Json & { expect: { blocks: (Json | string)[] } })[];
};

// The recording's steps as the drivers take them, or null when prosemirror-view has no part in
// one. A block named by id is found by its place in what the view held before the step.
export function stepsOf(script: Recorded): Step[] | null {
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
      if (recorded.do === "compose") return { compose: recorded.text as string };
      if (recorded.do === "remote") return { remote: recorded.steps as unknown[] };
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
          return { key: intent.key as string };
        case "command":
          return intent.block ? null : { command: intent.name as string, args: intent.args };
        case "select":
          return intent.blocks
            ? null
            : { select: at(intent.anchor as Json), to: at(intent.head as Json) };
        case "paste":
          return intent.html === undefined ? { paste: intent.text as string } : null;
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

// The schemas each recording runs on: its own, and for grid tables also the web editor's.
export function schemasOf(script: Recorded): { name: string; schema: Schema; preset: Preset }[] {
  const options = { mac: true, ...script.preset };
  if (script.schema === "standard") {
    return [
      { name: "standard", schema: standardSchema, preset: standardPreset(standardSchema, options) },
    ];
  }
  if (script.schema === "hosted") {
    const preset = lydiePreset(hostedSchema, options);
    return [{ name: "hosted", schema: hostedSchema, preset }];
  }
  const runs: { name: string; schema: Schema; preset: Preset }[] = [
    { name: "lydie", schema: lydieSchema, preset: lydiePreset(lydieSchema, options) },
  ];
  if (script.preset.tables === "grid") {
    runs.push({
      name: "lydie, blocks in a cell",
      schema: hostedSchema,
      preset: lydiePreset(hostedSchema, { ...options, fold: "editor" }),
    });
  }
  return runs;
}

import type { Schema } from "prosemirror-model";

import { loadModules } from "./modules";
import { failure, readSchema, Runner } from "./runner";
import type { Json, Modules, Op } from "./runner";
import { Session } from "./session";
import type { SessionSetup } from "./session";

export type Opened = { id: number } | { error: string };

// What the harness compares: ProseMirror itself, a copy with a planted bug, or the native library.
export type Engine = {
  name: string;
  openSchema(spec: string): Opened;
  // `{ doc, ops }` in, the canonical result of each operation out, both as JSON text.
  run(schema: number, input: string): string;
};

// With `state` the operations are for an editor's state (`session.ts`), else for a document.
export type Input = { doc: Json; ops: Op[]; state?: SessionSetup };

// The reference every other engine is held to.
export const prosemirror: Modules = await loadModules([]);

export function jsEngine(name: string, modules: Modules): Engine & { schemas: Schema[] } {
  const schemas: Schema[] = [];
  const opened = new Map<string, Opened>();
  return {
    name,
    schemas,
    openSchema(spec) {
      const known = opened.get(spec);
      if (known) return known;
      let result: Opened;
      try {
        result = { id: schemas.push(readSchema(modules, JSON.parse(spec))) - 1 };
      } catch (error) {
        result = { error: failure(modules, error).error! };
      }
      opened.set(spec, result);
      return result;
    },
    run(schema, input) {
      const { doc, ops, state } = JSON.parse(input) as Input;
      let runner: Runner | Session;
      try {
        runner = state
          ? new Session(modules, schemas[schema]!, doc, state)
          : new Runner(modules, schemas[schema]!, doc);
      } catch (error) {
        return JSON.stringify([failure(modules, error)]);
      }
      return JSON.stringify(ops.map((op) => runner.run(op)));
    },
  };
}

export function runCase(engine: Engine, spec: string, input: string): string {
  const opened = engine.openSchema(spec);
  return "error" in opened ? JSON.stringify([opened]) : engine.run(opened.id, input);
}

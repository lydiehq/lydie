// The JavaScript side of `bench.ts`, as Plume runs it: ProseMirror with Plume's faster walks over
// long fragments. It runs in Bun and in macOS's `jsc`, which has no modules, no console and its
// own clock.
import { Mark, Node, Schema, Slice } from "prosemirror-model";
import { findWrapping, Transform } from "prosemirror-transform";

import { installFastIndex } from "../../plume/src/fast-index";
import type { Json, Op, SchemaJson } from "./runner";

export type BenchInput = { schema: SchemaJson; doc: Json; ops: Op[] };

const shell = globalThis as unknown as {
  BENCH?: BenchInput;
  preciseTime?: () => number;
  print?: (line: string) => void;
};
const now = shell.preciseTime ? () => shell.preciseTime!() * 1000 : () => performance.now();

export function bench(input: BenchInput): number[] {
  installFastIndex();
  const schema = new Schema(input.schema);
  const doc = Node.fromJSON(schema, input.doc);
  return input.ops.map((op) => {
    const run = work(schema, input.doc, doc, op);
    const round = (times: number) => {
      const start = now();
      for (let i = 0; i < times; i++) run();
      return ((now() - start) * 1000) / times;
    };
    const times = Math.floor(Math.min(5000, Math.max(3, 20_000 / Math.max(round(3), 0.1))));
    return Math.min(...Array.from({ length: 25 }, () => round(times)));
  });
}

function work(schema: Schema, json: Json, doc: Node, op: Op): () => unknown {
  const slice = Slice.fromJSON(schema, op.slice ?? null);
  switch (op.op) {
    case "parse":
      return () => Node.fromJSON(schema, json);
    case "check":
      return () => doc.check();
    case "trReplace":
      return () => new Transform(doc).replace(op.from, op.to, slice);
    case "split":
      return () => new Transform(doc).split(op.pos, op.depth);
    case "deleteRange":
      return () => new Transform(doc).deleteRange(op.from, op.to);
    case "addMark": {
      const mark = Mark.fromJSON(schema, op.mark);
      return () => new Transform(doc).addMark(op.from, op.to, mark);
    }
    case "wrap":
      return () => {
        const range = doc.resolve(op.from).blockRange()!;
        const wrapping = findWrapping(range, schema.nodes[op.type]!)!;
        return new Transform(doc).wrap(range, wrapping);
      };
    default:
      throw new Error(`No benchmark ${op.op}`);
  }
}

if (shell.BENCH && shell.print) shell.print(JSON.stringify(bench(shell.BENCH)));

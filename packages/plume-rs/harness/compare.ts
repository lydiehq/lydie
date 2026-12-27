import { runCase } from "./engine";
import type { Engine, Input } from "./engine";
import type { Json, Op } from "./runner";
import type { SessionSetup } from "./session";

export type Mismatch = {
  // The first operation that differs, "schema" or "doc" when it does not get that far.
  op: string;
  index: number;
  expected: unknown;
  actual: unknown;
};

export function firstMismatch(ops: Op[], expected: string, actual: string): Mismatch | null {
  if (expected === actual) return null;
  const want = JSON.parse(expected) as unknown[];
  let got: unknown[];
  try {
    got = JSON.parse(actual) as unknown[];
  } catch {
    got = [{ unreadable: actual.slice(0, 200) }];
  }
  for (let i = 0; i < Math.max(want.length, got.length, 1); i++) {
    if (JSON.stringify(want[i]) !== JSON.stringify(got[i]))
      return { op: ops[i]?.op ?? "doc", index: i, expected: want[i], actual: got[i] };
  }
  // Equal once parsed: the text itself differs (a number's or a string's spelling).
  return { op: "text", index: 0, expected, actual };
}

export type Failing = { schema: Json; doc: Json; ops: Op[]; state?: SessionSetup };

type Path = (string | number)[];
type Container = { [key: string]: Json } & Json[];

function at(root: unknown, path: Path): Container {
  let value = root as Container;
  for (const key of path) value = value[key as number] as Container;
  return value;
}

// Every smaller version of the case that differs from it in one place.
function* smaller(failing: Failing): Generator<Failing> {
  const edit = (run: (copy: Failing) => void): Failing => {
    const copy = structuredClone(failing);
    run(copy);
    return copy;
  };
  for (let i = failing.ops.length - 1; i >= 0; i--)
    if (failing.ops.length > 1) yield edit((copy) => copy.ops.splice(i, 1));

  const paths: Path[] = [];
  const walk = (value: Json, path: Path) => {
    if (typeof value === "object" && value !== null)
      for (const [key, child] of Object.entries(value)) {
        paths.push([...path, Array.isArray(value) ? Number(key) : key]);
        walk(child, paths[paths.length - 1]!);
      }
  };
  walk(failing.doc, ["doc"]);
  walk(failing.ops as Json, ["ops"]);
  if (failing.state) walk(failing.state as Json, ["state"]);

  for (const path of paths) {
    const parent = path.slice(0, -1);
    const key = path[path.length - 1]!;
    const holder = path[path.length - 2];
    const value = at(failing, parent)[key as number] as Json;
    const isNode = typeof value === "object" && value !== null && "type" in value;
    if (typeof key === "number" && parent.length > 1) {
      yield edit((copy) => at(copy, parent).splice(key, 1));
      const inner = isNode && (value as { [key: string]: Json }).content;
      if (holder === "content" && Array.isArray(inner))
        yield edit((copy) => at(copy, parent).splice(key, 1, ...inner));
    } else if (key === "marks" || key === "attrs" || key === "structure") {
      if (parent.length > 2 || path[0] === "doc")
        yield edit((copy) => delete (at(copy, parent) as { [key: string]: Json })[key]);
    } else if (typeof value === "string" && ["text", "expr"].includes(String(key))) {
      const set = (text: string) => edit((copy) => void (at(copy, parent)[key as number] = text));
      if (value.length > 1) {
        yield set(value.slice(0, value.length >> 1));
        yield set(value.slice(value.length >> 1));
        for (let i = 0; i < Math.min(value.length, 24); i++)
          yield set(value.slice(0, i) + value.slice(i + 1));
        if (!/^a+$/.test(value)) yield set("a".repeat(value.length));
      }
    } else if (typeof value === "number" && value > 0 && Number.isInteger(value)) {
      for (const next of new Set([0, value >> 1, value - 2, value - 1]))
        if (next >= 0) yield edit((copy) => void (at(copy, parent)[key as number] = next));
    }
  }

  const schema = failing.schema as { [part: string]: { [name: string]: { [key: string]: Json } } };
  for (const part of ["nodes", "marks"]) {
    for (const name in schema[part]) {
      yield edit((copy) => delete at(copy, ["schema", part])[name as never]);
      for (const key in schema[part][name])
        yield edit((copy) => delete at(copy, ["schema", part, name])[key as never]);
    }
  }
}

export function compareCase(
  reference: Engine,
  other: Engine,
  { schema, doc, ops, state }: Failing,
): Mismatch | null {
  const spec = JSON.stringify(schema);
  const input = JSON.stringify({ doc, ops, state } satisfies Input);
  return firstMismatch(ops, runCase(reference, spec, input), runCase(other, spec, input));
}

// The smallest case it can find where the same operation still differs.
export function shrink(
  reference: Engine,
  other: Engine,
  failing: Failing,
  budget = 20_000,
): Failing {
  const { op } = compareCase(reference, other, failing) ?? {};
  let best = failing;
  let improved = true;
  while (improved && budget > 0) {
    improved = false;
    for (const candidate of smaller(best)) {
      if (budget-- <= 0) break;
      if (compareCase(reference, other, candidate)?.op === op) {
        best = candidate;
        improved = true;
        break;
      }
    }
  }
  return best;
}

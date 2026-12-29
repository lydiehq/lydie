// What y-tiptap's own tests get in place of what they import: Bun's runner under Vitest's names, and the editor that
// is tried. The tests are in `tests/`, as upstream has them but for the imports (packages/plume/scripts/y-tiptap-tests.ts).
import { afterEach, describe as group, jest, mock, spyOn, test } from "bun:test";
import nodeAssert from "node:assert";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import * as own from "@tiptap/y-tiptap";
import type { Schema } from "prosemirror-model";
import type { Command, EditorState, Transaction } from "prosemirror-state";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";

import { notCopied } from "./not-applicable";
import type { NotApplicable } from "./not-applicable";

export { afterEach, beforeEach, expect } from "bun:test";
export * from "@tiptap/y-tiptap";

export type View = {
  readonly state: EditorState;
  dispatch(tr: Transaction): void;
  destroy(): void;
  // Of an editor without y-tiptap's plugins: what the tests ask those for.
  readonly binding?: {
    mapping: Map<unknown, unknown>;
    undoManager: Y.UndoManager;
    commands: Record<"undo" | "redo", (...none: never[]) => Command>;
  };
};
type MakeView = (
  document: Y.Doc,
  schema: Schema | undefined,
  withUndo: boolean,
  awareness?: Awareness,
) => View;

let makeView: MakeView | null = null;
let views: View[] = [];
const viewOf = (state: EditorState) => views.find((view) => view.binding && view.state === state);
export const createTestView = (
  document: Y.Doc,
  schema?: Schema,
  withUndo = false,
  awareness?: Awareness,
) => {
  const view = makeView!(document, schema, withUndo, awareness);
  views.push(view);
  return view;
};

let running: Map<string, string> | null = null;

// One that does not apply has to fail: it is taken off the list the day it passes.
export const it = Object.assign(
  (name: string, run: () => void | Promise<unknown>) => {
    if (running?.delete(name)) test.failing(name, run);
    else test(name, run);
  },
  {
    each:
      <T>(rows: readonly T[]) =>
      (name: string, run: (row: T) => void | Promise<unknown>) =>
        rows.forEach((row, index) => {
          const own = Object(row) as Record<string, unknown>;
          const named = name
            .replace(/%s/, String(Array.isArray(row) ? row[0] : row))
            .replace(/%#/, String(index))
            .replace(/\$(\w+)/g, (all, key: string) => (key in own ? String(own[key]) : all));
          it(named, () => run(row));
        }),
  },
);

// Bun asks a group for its tests later, when another file may be read.
export function describe(name: string, tests: () => void) {
  const own = running;
  group(name, () => {
    running = own;
    tests();
    running = null;
  });
}

const finished: (() => void)[] = [];
export const onTestFinished = (run: () => void) => void finished.push(run);

export const vi = {
  fn: mock,
  spyOn,
  useFakeTimers: () => jest.useFakeTimers(),
  useRealTimers: () => jest.useRealTimers(),
  async waitFor(run: () => unknown) {
    for (let left = 100; left > 0; left--) {
      try {
        return await run();
      } catch {
        await Bun.sleep(10);
      }
    }
    return run();
  },
};

export const assert = Object.assign(
  (value: unknown, words?: string) => nodeAssert(value, words),
  nodeAssert,
  {
    isNull: (value: unknown, words?: string) => nodeAssert.strictEqual(value, null, words),
    isUndefined: (value: unknown, words?: string) =>
      nodeAssert.strictEqual(value, undefined, words),
    isNumber: (value: unknown, words?: string) => nodeAssert.equal(typeof value, "number", words),
    isNotNull: (value: unknown, words?: string) => nodeAssert.notStrictEqual(value, null, words),
    deepInclude(value: Record<string, unknown>, part: Record<string, unknown>, words?: string) {
      for (const [key, own] of Object.entries(part))
        nodeAssert.deepStrictEqual(value[key], own, words);
    },
  },
);

// Of y-tiptap's source, and not in the copy of it.
export const createEmptyMeta = () => ({ mapping: new Map(), isOMark: new Map() });
export function getSyncPluginState(state: EditorState) {
  const found = own.ySyncPluginKey.getState(state) ?? viewOf(state);
  if (!found) throw new Error("The editor requires ySyncPlugin");
  return found;
}

// Its plugins by what they answer, for an editor that has none of them.
export const yUndoPluginKey = {
  getState: (state: EditorState) => viewOf(state)?.binding ?? own.yUndoPluginKey.getState(state),
};
const history = (which: "undo" | "redo") => (state: EditorState) => {
  const view = viewOf(state);
  if (!view) return own[which](state);
  return view.binding!.commands[which]()(state, (tr) => view.dispatch(tr));
};
export const undo = history("undo");
export const redo = history("redo");

const TESTS = join(import.meta.dir, "tests");

// Runs them on an editor. Each test in `not` must be there and fail, and each file in it be there.
export function upstreamSuite(make: MakeView, not: readonly NotApplicable[]) {
  afterEach(() => {
    for (const run of finished.splice(0)) run();
    views = [];
  });
  const files = readdirSync(TESTS).filter((file) => file.endsWith(".ts"));
  const lists = new Map<string, Map<string, string>>();
  for (const file of files) {
    const own = not.filter((entry) => entry.file === file);
    if (own.some(({ test: name }) => name === undefined)) continue;
    const left = new Map(own.map(({ test: name, why }) => [name!, why]));
    lists.set(file, left);
    group(file.replace(".ts", ""), () => {
      running = left;
      makeView = make;
      require(join(TESTS, file));
      running = null;
    });
  }
  test("every test that is left out is one there is", () => {
    const stale = not.filter(({ file }) => !files.includes(file)).map(({ file }) => file);
    for (const [file, left] of lists)
      for (const name of left.keys()) stale.push(`${file}: ${name}`);
    stale.push(...notCopied.filter(({ file }) => files.includes(file)).map(({ file }) => file));
    nodeAssert.deepStrictEqual(stale, []);
  });
}

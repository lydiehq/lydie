import { afterEach, expect, setSystemTime, test } from "bun:test";

import { sessionDriver } from "./drive";
import { recorded } from "./read-recordings";
import { stepsOf } from "./recordings";
import type { RunsOf } from "./recordings";
import { webDriver } from "./web";
import type { Outcome } from "./web";

// The conformance recordings in `dir`, the ones every adapter replays. Each runs through a Plume
// Session and through prosemirror-view with the same preset; after every step both hold the same
// document, selection and toolbar state. A script with a step prosemirror-view has no part in (a
// phone's cell sheet, blocks picked by their handles, an autocorrection, HTML, which the browser
// parses here) is left to the adapters, by the names in `left`. `differs` says why the two may not
// agree yet; such a script must still differ.
export function replaySuite(dir: string, runsOf: RunsOf, left: readonly string[]) {
  afterEach(() => {
    setSystemTime();
    document.body.replaceChildren();
  });

  const LEFT_TO_ADAPTERS: string[] = [];

  for (const script of recorded(dir)) {
    const steps = stepsOf(script);
    if (!steps) {
      LEFT_TO_ADAPTERS.push(script.name);
      continue;
    }
    for (const { name: schemaName, schema, preset } of runsOf(script)) {
      const run = script.differs ? test.failing : test;
      run(`${schemaName}${script.preset.tables ? ", grid" : ""}: ${script.name}`, async () => {
        const doc = schema.nodeFromJSON(script.doc);
        const session = sessionDriver(schema, doc, preset);
        const web = webDriver(schema, doc, preset);
        const start = Date.UTC(2026, 0, 1);
        for (const [index, step] of steps.entries()) {
          // A second apart, so each step is its own undo step on both sides.
          setSystemTime(start + index * 1000);
          await session.run(step);
          await web.run(step);
          const expected: Outcome = session.outcome();
          expect({ step: index, ...web.outcome() }).toEqual({ step: index, ...expected });
          expect(web.twins(), `one node twice, step ${index}`).toEqual([]);
        }
        web.destroy();
        session.destroy();
      });
    }
  }

  // So that a change in that list is seen.
  test("the recordings left to the adapters", () => {
    expect([...new Set(LEFT_TO_ADAPTERS)].sort()).toEqual([...left]);
  });
}

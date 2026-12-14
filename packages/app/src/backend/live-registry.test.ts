import { expect, test } from "bun:test";

import { createLiveRegistry } from "./live-registry.ts";
import type { LiveSource } from "./live-registry.ts";

function counted() {
  const runs = { started: 0, stopped: 0 };
  const source: LiveSource<number> = () => {
    runs.started += 1;
    return () => (runs.stopped += 1);
  };
  return { runs, source: () => source };
}

test("a handle kept past its shutdown that is subscribed again is still stopped by close", () => {
  const registry = createLiveRegistry({ lingerMs: 0 });
  const { runs, source } = counted();
  const handle = registry.get("q", source);
  handle.subscribe(() => {})();
  expect(runs).toEqual({ started: 1, stopped: 1 });

  handle.subscribe(() => {});
  expect(registry.peek("q")).toBe(handle);
  registry.close();
  expect(runs).toEqual({ started: 2, stopped: 2 });
});

test("nothing starts once the registry is closed", () => {
  const registry = createLiveRegistry({ lingerMs: 0 });
  const { runs, source } = counted();
  const handle = registry.get("q", source);
  registry.close();
  handle.subscribe(() => {});
  registry.get("q", source).subscribe(() => {});
  expect(runs.started).toBe(0);
});

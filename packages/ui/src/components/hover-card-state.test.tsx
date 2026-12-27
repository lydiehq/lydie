import { afterEach, test } from "bun:test";

import { act, cleanup, renderHook } from "@testing-library/react";

import { useHoverCardState } from "./hover-card-state.ts";

afterEach(cleanup);

async function until(predicate: () => boolean, ms = 3000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) throw new Error("Timed out waiting");
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  }
}

test("another card closing does not cancel the one waiting to open", async () => {
  const options = { delay: 20, closeDelay: 0 };
  const waiting = renderHook(() => useHoverCardState(options));
  const other = renderHook(() => useHoverCardState(options));

  act(() => waiting.result.current.open());
  // The pointer passed over another trigger that never opened.
  act(() => other.result.current.close());
  await until(() => waiting.result.current.isOpen);
});

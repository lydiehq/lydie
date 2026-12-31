import { afterEach, test } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { Host, Toast } from "../host/host.ts";
import { createStore } from "../host/stores.ts";
import { HostInternalContext } from "./context.ts";
import { Toasts } from "./Toasts.tsx";

afterEach(cleanup);

async function until(predicate: () => boolean, ms = 20_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) throw new Error("Timed out waiting");
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  }
}

test("a toast trimmed while it is being swiped does not pause the others for good", async () => {
  const toasts = createStore<readonly Toast[]>([{ id: 1, title: "Swiped" }]);
  const host = { toasts } as unknown as Host;
  render(
    <HostInternalContext value={host}>
      <Toasts />
    </HostInternalContext>,
  );
  const swiped = screen.getByText("Swiped").closest("[role=status]") as HTMLElement;
  swiped.setPointerCapture = () => {};
  fireEvent.pointerDown(swiped, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
  fireEvent.pointerMove(swiped, { clientX: 10, clientY: 0, pointerId: 1 });

  // Newer toasts push it out of the list mid-swipe.
  act(() =>
    toasts.set(
      Array.from({ length: 10 }, (_, i) => ({ id: i + 2, title: `New ${i}`, duration: 20 })),
    ),
  );
  await until(() => toasts.get().length === 0);
});

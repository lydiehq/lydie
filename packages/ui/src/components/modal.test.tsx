import { afterEach, expect, test } from "bun:test";

import { cleanup, render, screen, waitFor } from "@testing-library/react";

import { Dialog } from "./Dialog";
import { Modal } from "./Modal";

const original = Object.getOwnPropertyDescriptor(Element.prototype, "getAnimations");
const globals = globalThis as { CSSTransition?: unknown };
const hadTransition = "CSSTransition" in globals;

afterEach(() => {
  cleanup();
  if (original) Object.defineProperty(Element.prototype, "getAnimations", original);
  else delete (Element.prototype as { getAnimations?: unknown }).getAnimations;
  if (!hadTransition) delete globals.CSSTransition;
});

// A transition cancelled midway rejects its `finished`; React Aria then never unmounts the modal,
// and its invisible backdrop takes every click in the window.
function cancelEveryTransition() {
  // happy-dom has no CSSTransition; React Aria checks for one as a modal enters.
  if (!hadTransition) globals.CSSTransition = class {};
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => {
      const finished = Promise.reject(new DOMException("cancelled", "AbortError"));
      finished.catch(() => {});
      return [{ playState: "running", timeline: document.timeline, finished }];
    },
  });
}

test("a modal whose exit transition is cancelled still goes away", async () => {
  cancelEveryTransition();
  const view = (isOpen: boolean) => (
    <Modal isOpen={isOpen}>
      <Dialog aria-label="Settings">Content</Dialog>
    </Modal>
  );
  const { rerender } = render(view(true));
  expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();

  rerender(view(false));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), { timeout: 3000 });

  rerender(view(true));
  expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
});

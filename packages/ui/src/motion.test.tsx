import { afterEach, expect, spyOn, test } from "bun:test";

import { act, cleanup, render } from "@testing-library/react";

import {
  prefersReducedMotion,
  REDUCE_MOTION_ATTRIBUTE,
  smoothScroll,
  useReducedMotion,
} from "./motion";

const root = document.documentElement;

afterEach(() => {
  cleanup();
  root.removeAttribute(REDUCE_MOTION_ATTRIBUTE);
});

test("motion is reduced when the app asks for it", () => {
  expect(prefersReducedMotion()).toBe(false);
  expect(smoothScroll()).toBe("smooth");
  root.setAttribute(REDUCE_MOTION_ATTRIBUTE, "");
  expect(prefersReducedMotion()).toBe(true);
  expect(smoothScroll()).toBe("auto");
});

test("motion is reduced when the system asks for it", () => {
  const media = spyOn(window, "matchMedia").mockImplementation(
    (query) => ({ matches: query.includes("reduced-motion") }) as MediaQueryList,
  );
  try {
    expect(prefersReducedMotion()).toBe(true);
  } finally {
    media.mockRestore();
  }
});

test("the hook follows the setting while mounted", async () => {
  function Probe() {
    return <p>{useReducedMotion() ? "reduced" : "full"}</p>;
  }
  const { container } = render(<Probe />);
  expect(container.textContent).toBe("full");
  await act(async () => {
    root.setAttribute(REDUCE_MOTION_ATTRIBUTE, "");
    await Bun.sleep(5);
  });
  expect(container.textContent).toBe("reduced");
});

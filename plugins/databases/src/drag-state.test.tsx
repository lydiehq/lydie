import { afterEach, expect, test } from "bun:test";

import { act, cleanup, renderHook } from "@testing-library/react";

import { useDragState } from "./drag-state.ts";

afterEach(cleanup);

test("a drag that ends anywhere clears what it showed", () => {
  const { result } = renderHook(() => useDragState<string>());
  act(() => result.current[1]("tab"));
  expect(result.current[0]).toBe("tab");
  act(() => void window.dispatchEvent(new Event("dragend")));
  expect(result.current[0]).toBeNull();
  act(() => result.current[1]("tab"));
  act(() => void window.dispatchEvent(new Event("drop")));
  expect(result.current[0]).toBeNull();
});

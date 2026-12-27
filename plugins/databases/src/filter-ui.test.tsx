import { afterEach, expect, test } from "bun:test";

import { act, cleanup, renderHook } from "@testing-library/react";

import { FILTER_MENU, FilterUiProvider, useFilterUi } from "./filter-ui.tsx";
import type { FilterPopover } from "./filter-ui.tsx";

afterEach(cleanup);

test("one filter popover is open at a time, and closing one that is not open changes nothing", () => {
  const { result } = renderHook(() => useFilterUi(), { wrapper: FilterUiProvider });
  const value: FilterPopover = { kind: "chip", part: "value", index: 1 };
  act(() => result.current.show(FILTER_MENU));
  act(() => result.current.show(value));
  expect(result.current.open).toEqual(value);
  act(() => result.current.hide(FILTER_MENU));
  expect(result.current.open).toEqual(value);
  act(() => result.current.hide({ kind: "chip", part: "value", index: 1 }));
  expect(result.current.open).toEqual({ kind: "none" });
});

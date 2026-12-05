import { afterEach, expect, mock, test } from "bun:test";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { SwatchGrid } from "./SwatchGrid";

afterEach(cleanup);

const items = [
  { id: "blue", name: "Blue", className: "bg-blue-500" },
  { id: "gradient:dusk", name: "Dusk", style: { backgroundColor: "#123456" } },
];

test("the swatches are options by name, the chosen one selected; a press picks by id", () => {
  const onPick = mock((_id: string) => {});
  render(<SwatchGrid aria-label="Colors" items={items} columns={6} value="blue" onPick={onPick} />);
  const option = (name: string) => screen.getByRole("option", { name });
  expect(option("Blue").getAttribute("aria-selected")).toBe("true");
  expect(option("Dusk").getAttribute("aria-selected")).toBe("false");
  fireEvent.click(option("Dusk"));
  expect(onPick.mock.calls).toEqual([["gradient:dusk"]]);
  // The one it is already stays chosen.
  fireEvent.click(option("Blue"));
  expect(onPick).toHaveBeenCalledTimes(1);
});

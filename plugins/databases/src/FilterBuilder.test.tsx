import { afterEach, expect, test } from "bun:test";

import type {
  DatabaseProperty,
  FilterCondition,
  FilterGroup,
  FilterNode,
} from "@lydie/plugin-api/databases";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

import { FilterEditor } from "./FilterBuilder.tsx";

afterEach(cleanup);

const property = (id: string, type: DatabaseProperty["type"]) =>
  ({ id, name: id, key: id, type, config: {} }) as DatabaseProperty;
const properties = [property("Name", "text"), property("Points", "number")];

const condition = (
  propertyId: string,
  op: FilterCondition["op"],
  value: FilterCondition["value"],
): FilterCondition => ({ type: "condition", propertyId, op, value });
const group = (combinator: FilterGroup["combinator"], ...children: FilterNode[]): FilterGroup => ({
  type: "group",
  combinator,
  children,
});

function setup(initial: FilterNode | null) {
  const applied: (FilterNode | null)[] = [];
  function View() {
    const [filter, setFilter] = useState(initial);
    return (
      <FilterEditor
        properties={properties}
        filter={filter}
        onChange={(next) => {
          applied.push(next);
          setFilter(next);
        }}
      />
    );
  }
  render(<View />);
  return applied;
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

test("a condition reaches the view once it has a value, and stays while it has none", () => {
  const applied = setup(null);
  fireEvent.click(screen.getByRole("button", { name: "+ Add filter" }));
  expect(screen.getAllByTestId("filter-condition")).toHaveLength(1);
  expect(applied).toEqual([]);
  type("Value", "a");
  const written = group("and", condition("Name", "eq", "a"));
  expect(applied).toEqual([written]);
  type("Value", "");
  expect(applied).toEqual([written]);
  fireEvent.click(screen.getByRole("button", { name: "Remove filter" }));
  expect(applied).toEqual([written, null]);
});

test("a range of numbers takes both ends, written as in a cell", () => {
  const applied = setup(group("and", condition("Points", "between", [1, 2])));
  type("From", "3,5");
  type("To", "50%");
  expect(applied).toEqual([
    group("and", condition("Points", "between", [3.5, 2])),
    group("and", condition("Points", "between", [3.5, 0.5])),
  ]);
  type("To", "many");
  expect(screen.getByLabelText("To").getAttribute("aria-invalid")).toBe("true");
  expect(applied).toHaveLength(2);
});

test("a group of excluded conditions does not read as one that has to hold", () => {
  const not = group("not", condition("Name", "eq", "a"), condition("Name", "eq", "b"));
  setup(group("and", not));
  const shown = screen.getByRole("group", { name: "Filter group" });
  expect(shown.textContent).toContain("None of");
  expect(shown.textContent).not.toContain("And");
});

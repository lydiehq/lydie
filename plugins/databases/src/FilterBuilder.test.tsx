import { afterEach, expect, test } from "bun:test";

import { BackendProvider } from "@lydie/plugin-api";
import type { Backend } from "@lydie/plugin-api";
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
const properties = [
  property("Name", "text"),
  property("Points", "number"),
  property("Owner", "person"),
  property("Files", "files"),
  { ...property("Late", "formula"), config: { expression: "Points > 3" } },
];

const members = {
  data: [{ userId: "u2", userName: "Anna" }],
  isLoading: false,
  error: undefined,
};
const backend = {
  info: { mode: "synced", workspaceId: "ws", userId: "u1" },
  live: () => ({ key: "members", getSnapshot: () => members, subscribe: () => () => {} }),
} as unknown as Backend;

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
  render(
    <BackendProvider backend={backend}>
      <View />
    </BackendProvider>,
  );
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

// No layout here: what wraps is the parts of the condition, and the button is not among them.
test("the remove button stays beside a condition that wraps", () => {
  setup(group("and", condition("Points", "between", [1, 2])));
  const wrapping = screen.getByLabelText("To").closest(".flex-wrap")!;
  expect(wrapping).not.toBeNull();
  expect(wrapping.contains(screen.getByRole("button", { name: "Remove filter" }))).toBe(false);
});

test("a person is picked by name and kept by id", () => {
  const applied = setup(group("and", condition("Owner", "contains", { me: true })));
  fireEvent.click(screen.getByRole("button", { name: "Value: Me" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Anna" }));
  expect(applied).toEqual([group("and", condition("Owner", "contains", "u2"))]);
  expect(screen.getByRole("button", { name: "Value: Anna", hidden: true })).toBeTruthy();
});

test("a formula that gives a checkbox is filtered as one, files only by whether there are any", () => {
  setup(group("and", condition("Late", "eq", true), condition("Files", "isEmpty", null)));
  const said = screen.getAllByTestId("filter-condition").map((el) => el.textContent);
  expect(said[0]).toContain("Checked");
  expect(said[1]).toContain("is empty");
  expect(screen.getAllByLabelText("Value")).toHaveLength(1);
});

test("a group of excluded conditions does not read as one that has to hold", () => {
  const not = group("not", condition("Name", "eq", "a"), condition("Name", "eq", "b"));
  setup(group("and", not));
  const shown = screen.getByRole("group", { name: "Filter group" });
  expect(shown.textContent).toContain("None of");
  expect(shown.textContent).not.toContain("And");
});

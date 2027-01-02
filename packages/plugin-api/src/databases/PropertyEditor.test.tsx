// The shared value editors (used by the properties panel and the database table), in a DOM.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import type { Color } from "@lydie/contract";
import type { PropertyLike } from "@lydie/contract/collection";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";

import type { Backend } from "../backend.ts";
import { BackendProvider, HostProvider } from "../react.tsx";
import type { HostBridge } from "../react.tsx";
import { OptionList } from "./OptionList.tsx";
import { PropertyEditor } from "./PropertyEditor.tsx";
import { PropertyValueView } from "./PropertyValueView.tsx";

afterEach(cleanup);

const executed: { id: string; input: unknown }[] = [];
const backend = {
  info: { mode: "local", workspaceId: "ws", persistent: true },
  execute: async (id: string, input: unknown) => {
    executed.push({ id, input });
    if (refuse) throw new Error(refuse);
    return {};
  },
  // Records what runs inside as the operations themselves.
  transaction: async (_label: string, fn: (ops: unknown) => Promise<unknown>) => {
    const run = (method: string) => async (input: unknown) =>
      executed.push({ id: `database.${method}`, input });
    await fn({ database: { updateOption: run("updateOption"), moveOption: run("moveOption") } });
  },
  query: async () => [{ id: "a" }, { id: "b" }],
  live: () => ({
    key: "x",
    getSnapshot: () => EMPTY,
    subscribe: () => () => {},
  }),
} as unknown as Backend;
const EMPTY = { data: [], isLoading: false, error: undefined };
let refuse: string | null = null;
const notified: { title: string }[] = [];
const confirms: { message: string; destructive?: boolean }[] = [];
let confirmAnswer = true;
const host = {
  app: {
    backend,
    historyScope: () => "default",
    notify: (options: { title: string }) => notified.push(options),
    confirm: async (options: { message: string; destructive?: boolean }) => {
      confirms.push(options);
      return confirmAnswer;
    },
    formatKeybinding: () => "⌘Z",
  },
} as unknown as HostBridge;

beforeEach(() => {
  executed.length = 0;
  notified.length = 0;
  confirms.length = 0;
  confirmAnswer = true;
  refuse = null;
});

const text: PropertyLike = { id: "p1", name: "Notes", key: "Notes", type: "text", config: {} };
const number: PropertyLike = {
  id: "p2",
  name: "Points",
  key: "Points",
  type: "number",
  config: {},
};
const select: PropertyLike = {
  id: "01964000-0000-0000-0000-000000000000",
  name: "Status",
  key: "Status",
  type: "select",
  databaseId: "db",
  config: {
    options: [
      { id: "01JO0000000000000000000001", name: "Todo", color: "gray" },
      { id: "01JO0000000000000000000002", name: "Done", color: "green" },
    ],
  },
};
const tags: PropertyLike = { id: "p4", name: "Tags", key: "Tags", type: "multiSelect", config: {} };

function setup(property: PropertyLike, value: unknown, initialText?: string) {
  const onChange = mock((_v: unknown) => {});
  const onClose = mock((_r: string) => {});
  const view = render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <PropertyEditor
          property={property}
          value={value}
          onChange={onChange}
          onClose={onClose}
          {...(initialText !== undefined ? { initialText } : {})}
        />
      </HostProvider>
    </BackendProvider>,
  );
  return { ...view, onChange, onClose };
}

describe("text editor", () => {
  test("Enter commits and closes; type-to-edit replaces the value", () => {
    const { getByLabelText, onChange, onClose } = setup(text, "old", "n");
    const field = getByLabelText("Notes") as HTMLTextAreaElement;
    expect(field.value).toBe("n");
    fireEvent.change(field, { target: { value: "new" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("new");
    expect(onClose).toHaveBeenCalledWith("commit");
  });

  test("Escape cancels without writing", () => {
    const { getByLabelText, onChange, onClose } = setup(text, "old");
    const field = getByLabelText("Notes");
    fireEvent.change(field, { target: { value: "changed" } });
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.blur(field);
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledWith("cancel");
  });

  test("Tab commits and asks to move on", () => {
    const { getByLabelText, onChange, onClose } = setup(text, "", "x");
    fireEvent.keyDown(getByLabelText("Notes"), { key: "Tab", shiftKey: true });
    expect(onChange).toHaveBeenCalledWith("x");
    expect(onClose).toHaveBeenCalledWith("shiftTab");
  });
});

describe("number editor", () => {
  test("parses, and refuses what is not a number", () => {
    const { getByLabelText, getByRole, onChange } = setup(number, 1);
    const field = getByLabelText("Points");
    fireEvent.change(field, { target: { value: "abc" } });
    expect(getByRole("alert")).toBeDefined();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "1,250" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(1250);
  });

  test("reads a decimal comma as a paste into the cell does", () => {
    const { getByLabelText, onChange } = setup(number, 1);
    const field = getByLabelText("Points");
    fireEvent.change(field, { target: { value: "3,5" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(3.5);
  });
});

describe("option editors", () => {
  test("select: filter, pick with Enter, create a new option", () => {
    const { getByRole, onChange, onClose } = setup(select, null);
    const box = getByRole("combobox");
    fireEvent.change(box, { target: { value: "do" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith("Todo");
    expect(onClose).toHaveBeenCalledWith("commit");
    fireEvent.change(box, { target: { value: "Blocked" } });
    const create = getByRole("option", { name: /Create/ });
    fireEvent.click(create);
    expect(onChange).toHaveBeenLastCalledWith("Blocked");
  });

  test("creating an option called as another was before makes a new one", async () => {
    const [todo, done] = select.config.options!;
    const formerNames = [{ name: "Waiting", until: "2026-03-01T10:00:00.000Z" }];
    const config = { options: [{ ...todo!, formerNames }, done!] };
    const { getByRole, onChange } = setup({ ...select, config }, null);
    fireEvent.change(getByRole("combobox"), { target: { value: "Waiting" } });
    fireEvent.click(getByRole("option", { name: /Create/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("Waiting"));
    expect(executed).toEqual([
      {
        id: "database.addOption",
        input: { propertyId: select.id, option: { name: "Waiting" } },
      },
    ]);
  });

  test("select: an option's name, colour and deletion are operations", () => {
    const { getByLabelText, getByRole, onClose } = setup(select, "Todo");
    const optionId = "01JO0000000000000000000002";
    fireEvent.click(getByLabelText("Edit Done"));
    fireEvent.click(getByLabelText("blue"));
    fireEvent.click(getByLabelText("Edit Done"));
    const name = getByLabelText("Name of Done");
    fireEvent.change(name, { target: { value: "Shipped" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(document.activeElement).toBe(getByRole("combobox"));
    fireEvent.click(getByLabelText("Edit Done"));
    fireEvent.click(getByLabelText("Delete Done"));
    expect(executed).toEqual([
      { id: "database.updateOption", input: { propertyId: select.id, optionId, color: "blue" } },
      { id: "database.updateOption", input: { propertyId: select.id, optionId, name: "Shipped" } },
      { id: "database.deleteOption", input: { propertyId: select.id, optionId } },
    ]);
    expect(onClose).not.toHaveBeenCalled();
  });

  test("a page's own tag: deleted from every page that has it, after saying how many", async () => {
    const { getByLabelText, getByRole, onClose } = setup(tags, ["a", "b"]);
    fireEvent.click(getByLabelText("Edit b"));
    fireEvent.click(getByRole("button", { name: "Delete from every page" }));
    expect(onClose).toHaveBeenCalledWith("cancel");
    await waitFor(() => expect(executed.length).toBe(1));
    expect(confirms[0]).toMatchObject({ message: "Delete “b” from 2 pages?", destructive: true });
    expect(executed[0]).toEqual({
      id: "doc.deletePropertyValue",
      input: { workspaceId: "ws", key: "Tags", value: "b" },
    });
  });

  test("a page's own tag: nothing is deleted when the person cancels", async () => {
    confirmAnswer = false;
    const { getByLabelText, getByRole } = setup(tags, ["a"]);
    fireEvent.click(getByLabelText("Edit a"));
    fireEvent.click(getByRole("button", { name: "Delete from every page" }));
    await waitFor(() => expect(confirms.length).toBe(1));
    expect(executed).toEqual([]);
  });

  test("the X in a selected option's pill takes it off", () => {
    const { getByLabelText, onChange } = setup(tags, ["a", "b"]);
    const remove = getByLabelText("Remove a");
    expect(remove.closest("[data-option=a]")).not.toBeNull();
    fireEvent.click(remove);
    expect(onChange).toHaveBeenLastCalledWith(["b"]);
  });

  test("multi-select toggles and removes with Backspace", () => {
    const { getByRole, onChange } = setup(tags, ["a", "b"]);
    const box = getByRole("combobox");
    fireEvent.keyDown(box, { key: "Backspace" });
    expect(onChange).toHaveBeenLastCalledWith(["a"]);
    fireEvent.change(box, { target: { value: "c" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith(["a", "b", "c"]);
  });
});

describe("option list", () => {
  const option = (id: string, name: string, group?: "todo" | "inProgress" | "complete") => ({
    id,
    name,
    color: "gray" as Color,
    ...(group ? { group } : {}),
  });
  const listOf = (type: "select" | "status", options: ReturnType<typeof option>[]) => (
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <OptionList property={{ ...select, type, config: { options } }} />
      </HostProvider>
    </BackendProvider>
  );
  const list = (type: "select" | "status", options: ReturnType<typeof option>[]) =>
    render(listOf(type, options));
  type Option = ReturnType<typeof option>;
  const priority = [option("h", "High"), option("l", "Low"), option("m", "Medium")];
  const status = [
    option("t", "Todo", "todo"),
    option("d", "Doing", "inProgress"),
    option("s", "Shipped", "complete"),
  ];
  const propertyId = select.id;

  // happy-dom lays nothing out and its drag events carry no data: every option and the "add"
  // field under them is 28 px high, and the option is dragged to `clientY` from the list's top.
  function drag(view: ReturnType<typeof list>, handle: Element, clientY: number) {
    const root = view.getByTestId("option-list");
    root.querySelectorAll("[data-option-id], [data-option-end]").forEach((el, index) => {
      Object.defineProperty(el, "offsetTop", { value: index * 28, configurable: true });
      Object.defineProperty(el, "offsetHeight", { value: 28, configurable: true });
    });
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      setDragImage: () => {},
      get types() {
        return [...data.keys()];
      },
    };
    const fire = (type: string, target: Element, clientY: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      act(() => void target.dispatchEvent(event));
    };
    fire("dragstart", handle, 0);
    fire("dragover", root, clientY);
    fireEvent.drop(root, { dataTransfer });
  }

  test("each option's delete is always shown, not only on hover", () => {
    const view = list("select", priority);
    const remove = view.getByLabelText("Delete High");
    expect(remove.closest(".hidden")).toBeNull();
    expect(view.getByLabelText("Move High down").closest(".hidden")).not.toBeNull();
    fireEvent.click(remove);
    expect(executed).toEqual([
      { id: "database.deleteOption", input: { propertyId, optionId: "h" } },
    ]);
  });

  test("a dragged option goes to the place it is nearest when dropped", () => {
    const view = list("select", priority);
    const [high, , medium] = view.getAllByRole("listitem");
    // Without Medium the places are at 0 (before High), 28 (before Low) and 56 (last).
    drag(view, within(medium!).getByTestId("option-handle"), 20);
    expect(executed).toEqual([
      { id: "database.moveOption", input: { propertyId, optionId: "m", index: 1 } },
    ]);
    executed.length = 0;
    drag(view, within(high!).getByTestId("option-handle"), 60);
    expect(executed).toEqual([
      { id: "database.moveOption", input: { propertyId, optionId: "h", index: 2 } },
    ]);
  });

  test("the buttons move one place, and the ends do not move further", () => {
    const view = list("select", priority);
    fireEvent.click(view.getByLabelText("Move Medium up"));
    fireEvent.click(view.getByLabelText("Move High down"));
    expect(executed.map((e) => e.input)).toEqual([
      { propertyId, optionId: "m", index: 1 },
      { propertyId, optionId: "h", index: 1 },
    ]);
    expect((view.getByLabelText("Move High up") as HTMLButtonElement).disabled).toBe(true);
    expect((view.getByLabelText("Move Medium down") as HTMLButtonElement).disabled).toBe(true);
  });

  test("a moved option keeps the focus, also when another change comes before its move", async () => {
    const [high, low, medium] = priority as [Option, Option, Option];
    const view = list("select", priority);
    const up = view.getByLabelText("Move Medium up");
    up.focus();
    await act(async () => void fireEvent.click(up));
    const recoloured: Option = { ...high, color: "red" };
    view.rerender(listOf("select", [recoloured, low, medium]));
    // Moving its element drops the focus, which happy-dom does not do by itself.
    up.blur();
    view.rerender(listOf("select", [recoloured, medium, low]));
    const row = view.getByLabelText("Name of Medium").closest("li")!;
    expect(row.contains(document.activeElement)).toBe(true);
  });

  test("focus that left the list before an option moved stays where it went", async () => {
    const [high, low, medium] = priority as [Option, Option, Option];
    const view = list("select", priority);
    const elsewhere = document.body.appendChild(document.createElement("button"));
    await act(async () => void fireEvent.click(view.getByLabelText("Move Medium up")));
    elsewhere.focus();
    view.rerender(listOf("select", [high, medium, low]));
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  test("a status moves to the next group as one step, and is added to the group it is typed in", async () => {
    const view = list("status", status);
    await act(async () => void fireEvent.click(view.getByLabelText("Move Todo down")));
    expect(executed).toEqual([
      { id: "database.updateOption", input: { propertyId, optionId: "t", group: "inProgress" } },
      { id: "database.moveOption", input: { propertyId, optionId: "t", index: 0 } },
    ]);
    executed.length = 0;
    const field = view.getByLabelText("Add to In progress") as HTMLInputElement;
    fireEvent.change(field, { target: { value: " In review " } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field.value).toBe("");
    expect(executed).toEqual([
      {
        id: "database.addOption",
        input: { propertyId, option: { name: "In review", color: "yellow", group: "inProgress" } },
      },
    ]);
  });

  test("a name is saved when the field loses focus; a refused one goes back", async () => {
    const view = list("select", priority);
    const field = view.getByLabelText("Name of Low") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "  " } });
    fireEvent.blur(field);
    expect(field.value).toBe("Low");
    expect(executed).toEqual([]);
    refuse = 'Option "High" exists';
    fireEvent.change(field, { target: { value: "High" } });
    await act(async () => void fireEvent.blur(field));
    expect(executed).toEqual([
      { id: "database.updateOption", input: { propertyId, optionId: "l", name: "High" } },
    ]);
    expect(field.value).toBe("Low");
    expect(notified.map((n) => n.title)).toEqual(["Could not rename the option"]);
  });
});

describe("value view", () => {
  test("options as pills, checkboxes as state, dates formatted", () => {
    const { getByText, getByRole } = render(
      <BackendProvider backend={backend}>
        <PropertyValueView property={select} value="Done" />
        <PropertyValueView
          property={{ id: "c", name: "Done", key: "Done", type: "checkbox", config: {} }}
          value={true}
        />
        <PropertyValueView
          property={{ id: "d", name: "Due", key: "Due", type: "date", config: {} }}
          value="2026-11-13/2026-11-15"
        />
      </BackendProvider>,
    );
    expect(getByText("Done")).toBeDefined();
    expect(getByRole("img", { name: "Checked" })).toBeDefined();
    expect(getByText("Nov 13, 2026 → Nov 15, 2026")).toBeDefined();
  });
});

describe("relation editor", () => {
  const target = "01964000-0000-0000-0000-0000000000aa";
  const statusId = "01964000-0000-0000-0000-0000000000bb";
  const titleId = "01964000-0000-0000-0000-0000000000cc";
  const definition = {
    database: { id: target, config: {} },
    properties: [
      { id: titleId, name: "Name", key: "name", type: "title", config: {} },
      { id: statusId, name: "Status", key: "Status", type: "select", config: {} },
    ],
    views: [],
  };
  const limit = { type: "condition", propertyId: statusId, op: "eq", value: "Active" } as const;
  const project: PropertyLike = {
    id: "p5",
    name: "Project",
    key: "Project",
    type: "relation",
    config: {
      relation: {
        databaseId: target,
        twoWay: false,
        reversePropertyId: null,
        limit: "many",
        filter: limit,
      },
    },
  };

  // Answers database.get with the target and records every database.view query.
  function relationBackend() {
    const queries: { view: { config: { filter: unknown; limit?: unknown; sorts?: unknown } } }[] =
      [];
    const definitionState = { data: [definition], isLoading: false, error: undefined };
    const live = (id: string, params: unknown) => {
      if (id === "database.view") queries.push(params as (typeof queries)[number]);
      const state = id === "database.get" ? definitionState : EMPTY;
      return {
        key: `${id}:${JSON.stringify(params)}`,
        getSnapshot: () => state,
        subscribe: () => () => {},
      };
    };
    return { backend: { ...backend, live } as unknown as Backend, queries };
  }

  test("offers pages past the row limit of the collection's first view", () => {
    const { backend: b, queries } = relationBackend();
    render(
      <BackendProvider backend={b}>
        <PropertyEditor property={project} value={null} onChange={() => {}} onClose={() => {}} />
      </BackendProvider>,
    );
    // What a query leaves out is taken from that view.
    expect(queries.at(-1)!.view.config).toMatchObject({ limit: null, sorts: [] });
  });

  test("offers only the pages its filter allows, and Show all lifts it", () => {
    const { backend: b, queries } = relationBackend();
    const view = render(
      <BackendProvider backend={b}>
        <PropertyEditor property={project} value={null} onChange={() => {}} onClose={() => {}} />
      </BackendProvider>,
    );
    expect(queries.at(-1)!.view.config.filter).toEqual(limit);
    fireEvent.change(view.getByRole("combobox"), { target: { value: "atl" } });
    expect(queries.at(-1)!.view.config.filter).toEqual({
      type: "group",
      combinator: "and",
      children: [limit, { type: "condition", propertyId: titleId, op: "contains", value: "atl" }],
    });
    fireEvent.click(view.getByRole("button", { name: "Show all" }));
    expect(queries.at(-1)!.view.config.filter).toEqual({
      type: "condition",
      propertyId: titleId,
      op: "contains",
      value: "atl",
    });
  });
});

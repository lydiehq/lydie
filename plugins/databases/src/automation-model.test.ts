import { describe, expect, it } from "bun:test";

import type { Automation, DatabaseProperty } from "@lydie/plugin-api/databases";

import {
  actionKindOf,
  automationText,
  buttonText,
  defaultName,
  newAction,
  newAutomation,
  nextProperty,
  problemOf,
  valueKindOf,
  valueKindsFor,
  valueOfKind,
  withAutomation,
  withoutAutomation,
} from "./automation-model.ts";
import type { Names } from "./automation-model.ts";

const prop = (
  id: string,
  name: string,
  type: DatabaseProperty["type"],
  config: DatabaseProperty["config"] = {},
) => ({ id, name, type, config }) as DatabaseProperty;

const status = prop("s", "Status", "status", {
  options: [
    { id: "o1", name: "Not started", color: "default", group: "todo" },
    { id: "o2", name: "Done", color: "green", group: "complete" },
  ],
});
const completed = prop("c", "Completed", "date");
const points = prop("p", "Points", "number");
const done = prop("d", "Shipped", "checkbox");
const owner = prop("o", "Owner", "person");
const project = prop("r", "Project", "relation", {
  relation: { databaseId: "projects", twoWay: true, reversePropertyId: "t", limit: "many" },
});
const tasks = [prop("n", "Name", "title"), status, completed, points, done, owner, project];
const phase = prop("ph", "Phase", "select");
const backlink = prop("t", "Tasks", "relation", {
  relation: { databaseId: "tasks", twoWay: true, reversePropertyId: "r", limit: "many" },
});

const names: Names = {
  properties: tasks,
  collection: (id) =>
    id === "projects" ? { title: "Projects", properties: [phase, backlink] } : null,
};

describe("automation sentences", () => {
  it("says what, in one sentence", () => {
    const automation: Pick<Automation, "trigger" | "actions"> = {
      trigger: { type: "valueChanged", propertyId: "s", to: { op: "eq", value: "Done" } },
      actions: [
        { type: "setValues", values: { c: { today: true }, p: { add: 1 }, o: { me: true } } },
        { type: "setValues", on: { relationPropertyId: "r" }, values: { ph: { copy: "s" } } },
        {
          type: "addPage",
          databaseId: "projects",
          title: "Follow up: {Name}",
          values: { ph: "Later" },
          linkBack: "t",
        },
      ],
    };
    expect(automationText(automation, names)).toBe(
      "When Status changes to Done, set Completed to today, add 1 to Points and set Owner to " +
        "whoever made the change, then set Phase to its Status on the pages in Project, then add " +
        "a page “Follow up: {Name}” to Projects with Phase set to Later, linked in Tasks",
    );
    expect(
      automationText(
        {
          trigger: { type: "pageAdded" },
          actions: [{ type: "setValues", values: { c: null, d: false } }],
        },
        names,
      ),
    ).toBe("When a page is added, clear Completed and set Shipped to unchecked");
    expect(buttonText([], names)).toBe("Does nothing yet");
    expect(buttonText([{ type: "setValues", values: { s: "Done" } }], names)).toBe(
      "Set Status to Done",
    );
  });

  it("names an automation by its sentence when it has no name", () => {
    const long = newAutomation("a1", tasks);
    expect(defaultName(long, names)).toBe("When Status changes to Done, set Status to Done");
    long.actions = Array.from({ length: 5 }, () => ({
      type: "setValues" as const,
      values: { c: { today: true } },
    }));
    expect(defaultName(long, names).length).toBe(80);
  });
});

describe("the automation editor's model", () => {
  it("starts from a status changing to its first complete option", () => {
    const a = newAutomation("a1", tasks);
    expect(a.trigger).toEqual({
      type: "valueChanged",
      propertyId: "s",
      to: { op: "eq", value: "Done" },
    });
    expect(newAutomation("a2", tasks, "d").trigger).toEqual({
      type: "valueChanged",
      propertyId: "d",
      to: { op: "eq", value: true },
    });
    expect(newAutomation("a3", [points]).trigger).toEqual({ type: "pageAdded" });
  });

  it("offers the kinds of value a type can take", () => {
    for (const kind of valueKindsFor("date")) {
      expect(valueKindOf(valueOfKind(kind, completed, tasks))).toBe(kind);
    }
    expect(valueOfKind("copy", completed, tasks)).toEqual({ copy: "c" });
    expect(valueOfKind("value", status, tasks)).toBe("Done");
  });

  it("adds actions and values", () => {
    expect(actionKindOf(newAction("setLinked", tasks, "tasks"))).toBe("setLinked");
    expect(newAction("setLinked", tasks, "tasks")).toEqual({
      type: "setValues",
      on: { relationPropertyId: "r" },
      values: {},
    });
    expect(newAction("addPage", tasks, "tasks")).toEqual({
      type: "addPage",
      databaseId: "tasks",
      title: "",
    });
    // The title and computed properties are never set.
    expect(nextProperty({ s: "Done" }, tasks)?.id).toBe("c");
    expect(nextProperty({}, [prop("n", "Name", "title"), prop("f", "F", "formula")])).toBeNull();
  });

  it("says what is missing before saving", () => {
    expect(problemOf([], names, { needsAction: true })).toBe("Add at least one action.");
    expect(problemOf([], names, { needsAction: false })).toBeNull();
    expect(problemOf([{ type: "setValues", values: {} }], names, { needsAction: true })).toBe(
      "Pick a property to set.",
    );
    expect(problemOf([{ type: "addPage", databaseId: "" }], names, { needsAction: true })).toBe(
      "Pick the collection a page is added to.",
    );
    expect(
      problemOf([{ type: "setValues", values: { c: { copy: "" } } }], names, {
        needsAction: true,
      }),
    ).toBe("Pick the property a value is copied from.");
  });

  it("replaces, adds and removes automations in order", () => {
    const a = newAutomation("a", tasks);
    const b = newAutomation("b", tasks);
    expect(withAutomation([a], b).map((x) => x.id)).toEqual(["a", "b"]);
    expect(withAutomation([a, b], { ...a, enabled: false })[0]!.enabled).toBe(false);
    expect(withoutAutomation([a, b], "a").map((x) => x.id)).toEqual(["b"]);
  });
});

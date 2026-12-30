import { describe, expect, test } from "bun:test";

import type { ClipRule, DatabaseProperty } from "@lydie/plugin-api/databases";

import {
  fieldSelect,
  fieldTargets,
  missingFields,
  takenElsewhere,
  withField,
  withoutStaleFields,
  withType,
} from "./clips-model.ts";
import type { ClipCollection } from "./clips-model.ts";

const property = (id: string, name: string, type = "text", deletedAt: string | null = null) =>
  ({ id, name, key: name, type, config: {}, deletedAt }) as unknown as DatabaseProperty;

const collection = (id: string, createdAt: string, clips: ClipRule[]) =>
  ({ id, title: id, createdAt, config: { clips } }) as unknown as ClipCollection;

test("a type is listed once, and turning it off leaves the others", () => {
  const rules: ClipRule[] = [{ type: "recipe", fields: { Site: null } }];
  expect(withType(rules, "recipe", true)).toEqual(rules);
  const both = withType(rules, "video", true);
  expect(both).toEqual([...rules, { type: "video" }]);
  expect(withType(both, "recipe", false)).toEqual([{ type: "video" }]);
});

test("a field's choice is kept beside the others, and the last one to go takes `fields` along", () => {
  const chosen = withField([{ type: "recipe" }, { type: "video" }], "recipe", "Site", "p1");
  expect(chosen).toEqual([{ type: "recipe", fields: { Site: "p1" } }, { type: "video" }]);
  const both = withField(chosen, "recipe", "Author", null);
  expect(both[0]).toEqual({ type: "recipe", fields: { Site: "p1", Author: null } });
  const one = withField(both, "recipe", "Site", undefined);
  expect(one[0]).toEqual({ type: "recipe", fields: { Author: null } });
  expect(withField(one, "recipe", "Author", undefined)[0]).toEqual({ type: "recipe" });
});

test("fields of properties that are gone or hold no value are dropped before writing", () => {
  const properties = [property("p1", "Source"), property("p2", "Sum", "formula")];
  const rules: ClipRule[] = [
    { type: "recipe", fields: { Site: "p1", Author: "p2", Link: "gone", Rating: null } },
    { type: "video", fields: { Site: "gone" } },
  ];
  expect(withoutStaleFields(rules, properties)).toEqual([
    { type: "recipe", fields: { Site: "p1", Rating: null } },
    { type: "video" },
  ]);
});

describe("takenElsewhere", () => {
  const older = collection("older", "2026-01-01", [{ type: "recipe" }]);
  const newer = collection("newer", "2026-02-01", [{ type: "recipe" }, { type: "video" }]);
  const titles = (thisId: string) =>
    [...takenElsewhere([newer, older], thisId)].map(([type, c]) => [type, c.id]);

  test("the oldest collection that takes a type has it", () => {
    expect(titles("third")).toEqual([
      ["recipe", "older"],
      ["video", "newer"],
    ]);
  });

  test("a type both take is elsewhere for the newer one only", () => {
    expect(titles("newer")).toEqual([["recipe", "older"]]);
    expect(titles("older")).toEqual([["video", "newer"]]);
  });
});

test("only properties that hold a value can take a field", () => {
  const properties = [
    property("p1", "Source"),
    property("p2", "ID", "uniqueId"),
    property("p3", "Sum", "formula"),
    property("p4", "Old", "text", "2026-01-01"),
  ];
  expect(fieldTargets(properties).map((p) => p.id)).toEqual(["p1"]);
});

test("missing are the automatic fields without a property, not those left out or chosen", () => {
  const rule: ClipRule = { type: "video", fields: { Site: "p2", Author: null, Published: "gone" } };
  const properties = [property("p1", "link", "url"), property("p2", "Source")];
  expect(missingFields(rule, properties)).toEqual([{ key: "Duration", type: "text" }]);
});

test("a field's select shows its choice, and what automatic comes to", () => {
  const properties = [property("p1", "servings"), property("p2", "People")];
  const rule: ClipRule = {
    type: "recipe",
    fields: { Servings: "p2", Author: null, Site: "gone" },
  };
  expect(fieldSelect(rule, "Servings", properties)).toEqual({
    selected: "p2",
    automatic: "Automatic · servings",
  });
  expect(fieldSelect(rule, "Author", properties).selected).toBe("leaveOut");
  expect(fieldSelect(rule, "Site", properties).selected).toBeNull();
  expect(fieldSelect(rule, "Link", properties)).toEqual({
    selected: "automatic",
    automatic: "Automatic · kept on the page",
  });
});

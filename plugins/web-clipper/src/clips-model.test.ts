import { describe, expect, test } from "bun:test";

import type { ClipRule, DatabaseProperty } from "@lydie/plugin-api/databases";

import {
  destinationOf,
  fieldChip,
  fieldSummary,
  fieldTargets,
  missingFields,
  withDestination,
  withField,
  withoutStaleFields,
} from "./clips-model.ts";
import type { ClipCollection } from "./clips-model.ts";

const property = (id: string, name: string, type = "text", deletedAt: string | null = null) =>
  ({ id, name, key: name, type, config: {}, deletedAt }) as unknown as DatabaseProperty;

const collection = (id: string, createdAt: string, clips?: ClipRule[], title = id) =>
  ({ id, title, parentId: null, createdAt, config: { clips } }) as unknown as ClipCollection;

describe("destinationOf", () => {
  test("the oldest collection that takes a type has it, by id when made at once", () => {
    const list = [
      collection("c", "2026-02-01", [{ type: "recipe" }, { type: "video" }]),
      collection("b", "2026-01-01", [{ type: "recipe" }]),
      collection("a", "2026-01-01", [{ type: "recipe" }]),
    ];
    expect(destinationOf(list, "recipe")?.id).toBe("a");
    expect(destinationOf(list, "video")?.id).toBe("c");
    expect(destinationOf(list, "post")).toBeNull();
  });

  test("an inbox that takes a type itself is still the inbox", () => {
    const inbox = collection("i", "2026-01-01", [{ type: "post" }], "Inbox");
    expect(destinationOf([inbox], "post")).toBeNull();
  });
});

describe("withDestination", () => {
  const site: ClipRule = { type: "recipe", fields: { Site: null } };
  const list = [
    collection("a", "2026-01-01", [site, { type: "video" }]),
    collection("b", "2026-01-02", [{ type: "recipe" }]),
    collection("c", "2026-01-03"),
  ];

  test("one collection takes the type and the others stop", () => {
    expect(withDestination(list, "recipe", "c")).toEqual([
      { id: "a", clips: [{ type: "video" }] },
      { id: "b", clips: [] },
      { id: "c", clips: [{ type: "recipe" }] },
    ]);
  });

  test("a collection that takes the type keeps its fields", () => {
    expect(withDestination(list, "recipe", "a")).toEqual([{ id: "b", clips: [] }]);
  });

  test("for the inbox no collection takes it", () => {
    expect(withDestination(list, "recipe", null)).toEqual([
      { id: "a", clips: [{ type: "video" }] },
      { id: "b", clips: [] },
    ]);
  });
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

test("only properties that hold a value can take a field", () => {
  const properties = [
    property("p1", "Source"),
    property("p2", "ID", "uniqueId"),
    property("p3", "Sum", "formula"),
    property("p4", "Old", "text", "2026-01-01"),
  ];
  expect(fieldTargets(properties).map((p) => p.id)).toEqual(["p1"]);
});

test("missing are the fields that stay on the page, not those left out", () => {
  const rule: ClipRule = { type: "video", fields: { Site: "p2", Author: null, Published: "gone" } };
  const properties = [property("p1", "link", "url"), property("p2", "Source")];
  expect(missingFields(rule, properties)).toEqual([
    { key: "Published", type: "date" },
    { key: "Duration", type: "text" },
  ]);
  expect(fieldSummary(rule, properties)).toBe("2 of 5 fields fill a property");
});

test("a field's chip says where it really goes", () => {
  const properties = [property("p1", "servings"), property("p2", "People"), property("p3", "Site")];
  const rule: ClipRule = {
    type: "recipe",
    fields: { Servings: "p2", Author: null, Site: "gone" },
  };
  const chip = (key: string, r = rule) => {
    const { label, selected } = fieldChip(r, key, properties);
    return [label, selected];
  };
  expect(chip("Servings")).toEqual(["People", "p2"]);
  expect(chip("Servings", { type: "recipe" })).toEqual(["servings", "byName"]);
  expect(chip("Author")).toEqual(["Left out", "leaveOut"]);
  expect(chip("Site")).toEqual(["Site", "byName"]);
  expect(chip("Link")).toEqual(["On the page", "byName"]);
});

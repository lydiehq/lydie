import { describe, expect, it } from "bun:test";

import {
  copyName,
  effectiveDefault,
  newMenuItems,
  templateName,
  withTemplate,
} from "./templates-model.ts";

const bug = { id: "t1", title: "Bug report" };
const feature = { id: "t2", title: "" };

describe("templates model", () => {
  it("uses a default only while it is a live template", () => {
    expect(effectiveDefault([bug, feature], "t2")).toBe("t2");
    expect(effectiveDefault([bug], "t2")).toBeNull();
    expect(effectiveDefault([bug], undefined)).toBeNull();
  });

  it("lists an empty page and the templates, then the template actions", () => {
    expect(newMenuItems([], null)).toEqual([{ kind: "newTemplate" }]);
    expect(newMenuItems([bug, feature], "t1")).toEqual([
      { kind: "blank", isDefault: false },
      { kind: "template", id: "t1", name: "Bug report", isDefault: true },
      { kind: "template", id: "t2", name: "Untitled", isDefault: false },
      { kind: "newTemplate" },
      { kind: "editTemplates" },
    ]);
    expect(newMenuItems([bug], null)[0]).toEqual({ kind: "blank", isDefault: true });
  });

  it("adds a template after another or at the end, once", () => {
    expect(withTemplate(["a", "b"], "c")).toEqual(["a", "b", "c"]);
    expect(withTemplate(["a", "b"], "c", "a")).toEqual(["a", "c", "b"]);
    expect(withTemplate(["a", "b"], "a", "b")).toEqual(["b", "a"]);
    expect(withTemplate(["a"], "c", "gone")).toEqual(["a", "c"]);
  });

  it("names copies and untitled templates", () => {
    expect(templateName("  ")).toBe("Untitled");
    expect(copyName("Bug report", ["Bug report"])).toBe("Bug report copy");
    expect(copyName("Bug report", ["Bug report", "bug report copy"])).toBe("Bug report copy 2");
  });
});

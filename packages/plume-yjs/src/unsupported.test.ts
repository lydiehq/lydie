import { expect, test } from "bun:test";

import { standardSchema } from "@lydie/plume";
import * as Y from "yjs";

import { unsupportedIn } from "./unsupported";

test("an attribute named as what every object has is one the schema has no place for", () => {
  for (const name of ["constructor", "toString", "hasOwnProperty"]) {
    const element = new Y.XmlElement("heading");
    new Y.Doc().getXmlFragment("default").insert(0, [element]);
    element.setAttribute("level", 1 as never);
    expect(unsupportedIn(element, standardSchema)).toBeNull();
    element.setAttribute(name, "x");
    expect(unsupportedIn(element, standardSchema)).toContain(`no attribute "${name}"`);
  }
});

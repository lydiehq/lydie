import { expect, test } from "bun:test";

import { filterSlashItems } from "./typeahead.ts";

test("the / list puts what starts with the query before what contains it, as the web's does", () => {
  expect(filterSlashItems("quo").map((item) => item.id)).toEqual(["blockquote"]);
  expect(filterSlashItems("li").map((item) => item.id)).toEqual([
    "bulletList",
    "orderedList",
    "taskList",
    "toggle",
  ]);
  expect(filterSlashItems("ist")[0]!.id).toBe("bulletList");
  expect(filterSlashItems("nothing like it")).toEqual([]);
});

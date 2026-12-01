import { describe, expect, it } from "bun:test";

import { templateBundle } from "@lydie/plugin-api/templates";

import { contentsOf } from "./InstallDialog.tsx";

describe("contentsOf", () => {
  it("says what the reading list adds", () => {
    expect(contentsOf(templateBundle("reading-list")!)).toEqual([
      "Reading list, a page on how to use it",
      "Books, a collection with Shelf, All books and Read",
      "8 example pages to start from",
    ]);
  });

  it("says what the recipe book adds", () => {
    expect(contentsOf(templateBundle("recipes")!)).toEqual([
      "Recipe book, a page on how to use it",
      "Recipes, a collection with By course, All recipes and Quick",
      "8 example pages to start from",
    ]);
  });
});

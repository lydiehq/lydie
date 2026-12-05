import { describe, expect, test } from "bun:test";

import type { Backend } from "@lydie/plugin-api";

import { collectionEmbedTarget } from "./embed-target.ts";
import { parseBaseTarget } from "./InlineDatabase.tsx";
import { uniqueTitles } from "./unique-titles.ts";

const ID = "01968000-0000-7000-8000-000000000001";
const books = { id: ID, title: "Books" };

describe("embed targets per workspace kind", () => {
  test("a folder window writes the collection's name, which the file bridge keeps current", () => {
    const folder = { services: { vault: { folder: "/notes", mcp: null, settings: null } } };
    expect(collectionEmbedTarget(folder, books)).toBe("Books.base");
  });

  test("other windows write its id, which a rename cannot break", () => {
    expect(collectionEmbedTarget({ services: {} }, books)).toBe(`${ID}.base`);
    expect(collectionEmbedTarget({}, books)).toBe(`${ID}.base`);
    expect(parseBaseTarget(`${ID}.base`)).toEqual({ name: ID, view: null });
  });
});

function backendWith(collections: string[], pages: string[]) {
  return {
    info: { workspaceId: "ws" },
    async query(name: string, params: { text?: string }) {
      if (name === "database.list") return collections.map((title, i) => ({ id: `c${i}`, title }));
      if (name === "doc.search") {
        return [...collections, ...pages]
          .filter((title) => title.toLowerCase().includes(params.text!.toLowerCase()))
          .map((title, i) => ({ id: `d${i}`, title }));
      }
      return [];
    },
  } as unknown as Pick<Backend, "info" | "query">;
}

describe("unique titles for new collections", () => {
  test("skips titles of other collections and of pages", async () => {
    const backend = backendWith(["Untitled collection"], ["untitled collection 2"]);
    expect(await uniqueTitles(backend, ["Untitled collection", "Reading"])).toEqual([
      "Untitled collection 3",
      "Reading",
    ]);
  });

  test("titles made together differ from each other", async () => {
    expect(await uniqueTitles(backendWith([], []), ["Tasks", "Tasks"])).toEqual([
      "Tasks",
      "Tasks 2",
    ]);
  });
});

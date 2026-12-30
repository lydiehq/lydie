import { describe, expect, test } from "bun:test";

import { planFill, planSync, resolveFields, rowsWithoutLink, titleKey } from "./sync.ts";
import type { SourceField, SourceItem } from "./types.ts";

const fields: SourceField[] = [
  { key: "Year", name: "Year", type: "number" },
  { key: "Genres", name: "Genres", type: "multiSelect" },
  { key: "Poster", name: "Poster", type: "files" },
];

const prop = (name: string, type: string, key = name) =>
  ({ name, type, key, config: {} }) as Parameters<typeof resolveFields>[0][number];

const dune: SourceItem = {
  link: "https://example.com/film/dune/",
  title: "Dune",
  values: {
    Year: 2021,
    Genres: ["Science fiction", "Adventure"],
    Poster: ["https://img/dune.jpg"],
  },
  markdown: "![](https://img/dune.jpg)",
};

describe("resolveFields", () => {
  test("adds Link and every field the collection lacks", () => {
    const { add } = resolveFields([prop("Name", "title")], fields);
    expect(add.map((p) => [p.name, p.type])).toEqual([
      ["Link", "url"],
      ["Year", "number"],
      ["Genres", "multiSelect"],
      ["Poster", "files"],
    ]);
  });

  test("uses a person's own property with the same name, any case, under its own key", () => {
    const { keys, add } = resolveFields([prop("year", "number", "released")], fields);
    expect(keys.get("Year")?.key).toBe("released");
    expect(add.map((p) => p.name)).not.toContain("Year");
  });
});

describe("planSync", () => {
  test("creates pages for new items with their title, values and text", () => {
    const plan = planSync({ properties: [], rows: [], items: [dune], fields });
    expect(plan.created).toBe(1);
    expect(plan.writes).toEqual([
      {
        title: "Dune",
        values: {
          Link: "https://example.com/film/dune/",
          Year: 2021,
          Genres: ["Science fiction", "Adventure"],
          Poster: ["https://img/dune.jpg"],
        },
        markdown: "![](https://img/dune.jpg)",
      },
    ]);
  });

  test("gives created pages the source's defaults where the collection has the property", () => {
    const properties = [prop("Status", "select")];
    const plan = planSync({
      properties,
      rows: [],
      items: [dune],
      fields: [],
      defaults: { status: "To read", Shelf: "Kitchen" },
    });
    expect(plan.writes[0]!.values).toEqual({ Status: "To read", Link: dune.link });
  });

  test("matches pages by Link and writes only the source's values that changed", () => {
    const properties = [
      prop("Link", "url"),
      ...fields.map((f) => prop(f.name, f.type)),
      prop("Notes", "text"),
    ];
    const row = {
      id: "r1",
      title: "Dune (my copy)",
      properties: {
        Link: "https://EXAMPLE.com/film/dune",
        Year: 2020,
        Genres: ["Science fiction", "Adventure"],
        Notes: "Loved it",
      },
    };
    const plan = planSync({ properties, rows: [row], items: [dune], fields });
    expect(plan).toMatchObject({ created: 0, updated: 1, addProperties: [] });
    // Not the title, the text or the person's own Notes; Link and Genres are unchanged.
    expect(plan.writes).toEqual([
      { id: "r1", values: { Year: 2021, Poster: ["https://img/dune.jpg"] } },
    ]);
  });

  test("counts an item whose values are all there as unchanged, and skips repeats in a feed", () => {
    const properties = [prop("Link", "url"), ...fields.map((f) => prop(f.name, f.type))];
    const row = { id: "r1", title: "Dune", properties: { ...dune.values, Link: dune.link } };
    const plan = planSync({
      properties,
      rows: [row],
      items: [dune, { ...dune, title: "Again" }],
      fields,
    });
    expect(plan).toMatchObject({ created: 0, updated: 0, unchanged: 1, writes: [] });
  });

  test("leaves a value alone when the source has none or the property cannot take it", () => {
    const properties = [prop("Link", "url"), prop("Year", "text"), prop("Genres", "multiSelect")];
    const item = { ...dune, values: { Year: null, Genres: ["Drama"] } };
    const row = { id: "r1", title: "Dune", properties: { Link: dune.link, Year: "twenty-one" } };
    const plan = planSync({ properties, rows: [row], items: [item], fields });
    expect(plan.writes).toEqual([{ id: "r1", values: { Genres: ["Drama"] } }]);
  });
});

describe("lookups", () => {
  test("planFill writes the match's values and Link, never the title", () => {
    const plan = planFill({
      properties: [prop("Year", "number")],
      row: { id: "r1", title: "dune", properties: { Year: 1965 } },
      item: dune,
      fields,
    });
    expect(plan.writes).toEqual([
      {
        id: "r1",
        values: {
          Link: dune.link,
          Year: 2021,
          Genres: ["Science fiction", "Adventure"],
          Poster: ["https://img/dune.jpg"],
        },
      },
    ]);
  });

  test("rowsWithoutLink lists named pages that have not been looked up", () => {
    const rows = [
      { id: "a", title: "Dune", properties: {} },
      { id: "b", title: "Emma", properties: { Link: "https://x/emma" } },
      { id: "c", title: "", properties: {} },
    ];
    expect(rowsWithoutLink([prop("Link", "url")], rows).map((r) => r.id)).toEqual(["a"]);
  });

  test("titleKey compares titles without case, accents, articles or punctuation", () => {
    expect(titleKey("The Lord of the Rings: The Fellowship")).toBe(
      titleKey("lord of the rings - the fellowship!"),
    );
    expect(titleKey("Amélie")).toBe("amelie");
  });

  test("titleKey keeps the letters of every script", () => {
    expect(titleKey("Солярис!")).toBe(titleKey("солярис"));
    expect(titleKey("「七人の侍」")).toBe("七人の侍");
    expect(titleKey("東京物語")).not.toBe(titleKey("七人の侍"));
  });
});

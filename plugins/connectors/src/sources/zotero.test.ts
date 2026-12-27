import { describe, expect, test } from "bun:test";

import { context, fixture, json } from "./fixtures/index.ts";
import { libraryOf, typeName, zotero, zoteroItems } from "./zotero.ts";

const items = zoteroItems(await json<Parameters<typeof zoteroItems>[0]>("zotero-items.json"));

describe("zoteroItems on real items (a public group library)", () => {
  test("a journal article: authors, year, type, journal, DOI link, abstract as the text", () => {
    expect(items[0]).toMatchObject({
      link: "https://www.zotero.org/groups/test_items_library/items/ZD5CZHEH",
      title: "Urban segregation even on holiday: income differences in the choice of destinations",
      values: {
        Authors: "Ana Condeço-Melhorado, Juan Carlos García-Palomares, Javier Gutiérrez",
        Year: 2025,
        Type: "Journal article",
        Publication: "Findings",
        URL: "https://doi.org/10.32866/001c.141932",
        Tags: null,
        Added: "2026-03-11",
      },
      subtitle: "Ana Condeço-Melhorado, Juan Carlos García-Palomares, Javier Gutiérrez · 2025",
    });
    expect(items[0]!.markdown).toStartWith("Urban income segregation");
  });

  test("a book: its publisher, its own address without a DOI, its tags", () => {
    expect(items[1]!.values).toMatchObject({
      Type: "Book",
      Publication: "Doubleday",
      URL: "http://archive.org/details/scapegoat00duma",
      Tags: ["Aristocracy (Social class)"],
    });
  });

  test("more than three authors end in et al.; editors are not authors", () => {
    expect(items[5]!.values.Authors).toBe("Arpan Kumar Kar, Patrick Mikalef, Rohit Nishant et al.");
    expect(items[3]!.values.Authors).toBe("Patricia A. Quinn");
  });

  test("markup in a title is dropped; a chapter says its book", () => {
    expect(items[3]!.title).toBe(
      "Alban disbound: Codicological remarks on Matthew Paris's Life of St. Alban",
    );
    expect(items[3]!.values.Publication).toBe("The life of Saint Alban");
  });

  test("the year is found in any date; an item with nothing but a title still comes", () => {
    expect(items[6]!.values.Year).toBe(1992);
    expect(items[7]!.values.Year).toBe(2012);
    expect(items[4]).toMatchObject({
      title: "Website without an author or date or access date",
      values: { Authors: null, Year: null, Type: "Webpage" },
      subtitle: "",
    });
    expect(items[4]!.markdown).toBeUndefined();
  });

  test("notes, attachments and items without an address are left out", () => {
    const link = { alternate: { href: "https://www.zotero.org/groups/1/items/A" } };
    expect(
      zoteroItems([
        { links: link, data: { itemType: "note", title: "x" } },
        { links: link, data: { itemType: "attachment", title: "x.pdf" } },
        { data: { itemType: "book", title: "No address" } },
      ]),
    ).toEqual([]);
  });
});

describe("zotero settings", () => {
  test("a library is a group's address or number, or a user ID", () => {
    expect(libraryOf("https://www.zotero.org/groups/2205533/test_items_library")).toBe(
      "groups/2205533",
    );
    expect(libraryOf("zotero.org/groups/2205533")).toBe("groups/2205533");
    expect(libraryOf("group 2205533")).toBe("groups/2205533");
    expect(libraryOf(" 475425 ")).toBe("users/475425");
    expect(libraryOf("users/475425")).toBe("users/475425");
    expect(libraryOf("zotero.org/groups/test_items_library")).toBeNull();
    expect(libraryOf("dave")).toBeNull();
  });

  test("item types read as words", () => {
    expect(typeName("journalArticle")).toBe("Journal article");
    expect(typeName("book")).toBe("Book");
  });
});

describe("zotero.pull", () => {
  const settings = { library: "zotero.org/groups/2205533" };

  test("reads the library newest first, a page at a time, until a short page", async () => {
    const one = JSON.parse(await fixture("zotero-items.json")) as { key: string }[];
    const full = Array.from({ length: 100 }, (_, i) => ({
      ...one[0]!,
      links: { alternate: { href: `https://www.zotero.org/groups/1/items/K${i}` } },
    }));
    const base = "https://api.zotero.org/groups/2205533/items/top?format=json&v=3&limit=100";
    const { ctx, asked } = context({
      [`${base}&start=0&`]: JSON.stringify(full),
      [`${base}&start=100&`]: JSON.stringify(one),
    });
    const pulled = await zotero.pull!(settings, ctx);
    expect(pulled).toHaveLength(108);
    expect(asked).toEqual([
      `${base}&start=0&sort=dateAdded&direction=desc`,
      `${base}&start=100&sort=dateAdded&direction=desc`,
    ]);
  });

  test("a private library, a missing one and a wrong setting say what is wrong", async () => {
    await expect(
      zotero.pull!(settings, context({ "https://api.zotero.org": 403 }).ctx),
    ).rejects.toThrow("private");
    await expect(
      zotero.pull!(settings, context({ "https://api.zotero.org": 404 }).ctx),
    ).rejects.toThrow("no library");
    await expect(zotero.pull!({ library: "dave" }, context({}).ctx)).rejects.toThrow("user ID");
  });

  test("says which library is connected", () => {
    expect(zotero.describe!(settings)).toBe("Zotero group 2205533");
    expect(zotero.homepage!(settings)).toBe("https://www.zotero.org/groups/2205533");
    expect(zotero.homepage!({ library: "475425" })).toBeNull();
  });
});

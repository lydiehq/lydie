import { describe, expect, test } from "bun:test";

import { context, fixture, json } from "./fixtures/index.ts";
import { genresOf, openLibrary, openLibraryItems } from "./open-library.ts";

type Answer = { docs: Parameters<typeof openLibraryItems>[0] };
const SEARCH = await fixture("open-library-search.json");
const { docs } = await json<Answer>("open-library-search.json");

describe("openLibraryItems on a real search answer", () => {
  const items = openLibraryItems(docs);

  test("one book per work, in the answer's order", () => {
    expect(items.map((i) => i.link)).toEqual([
      "https://openlibrary.org/works/OL27482W",
      "https://openlibrary.org/works/OL219602W",
      "https://openlibrary.org/works/OL19659526W",
      "https://openlibrary.org/works/OL19817060W",
      "https://openlibrary.org/works/OL28536613W",
    ]);
  });

  test("a work with 93 subjects gets four short genres", () => {
    expect(items[0]!.values).toEqual({
      Cover: ["https://covers.openlibrary.org/b/id/14627509-L.jpg"],
      Author: "J.R.R. Tolkien",
      Year: 1937,
      Genres: ["Fantasy", "Arkenstone", "Battle of Five Armies", "Invisibility"],
      Pages: 310,
    });
    expect(items[0]!.image).toBe("https://covers.openlibrary.org/b/id/14627509-M.jpg");
    expect(items[0]!.markdown).toBe(
      "![The Hobbit](https://covers.openlibrary.org/b/id/14627509-L.jpg)",
    );
  });

  test("no cover, no author, no subjects: none of them, and no image", () => {
    expect(items[2]).toEqual({
      link: "https://openlibrary.org/works/OL19659526W",
      title: "The Hobbit",
      values: { Cover: null, Author: null, Year: 1975, Genres: null, Pages: 276 },
      markdown: "",
      subtitle: "1975",
    });
  });

  test("at most three authors, their names trimmed", () => {
    expect(items[1]!.values.Author).toBe("Charles Dixon, Sean Deming, J.R.R. Tolkien");
    expect(items[3]!.values.Author).toBe(
      "Hawaiian Sugar Planters' Association, Wisconsin Pharmaceutical Association",
    );
    expect(items[4]!.values.Author!.toString().split(", ")).toHaveLength(3);
    expect(items[4]!.values.Pages).toBeNull();
  });
});

describe("openLibraryItems edge cases", () => {
  test("docs without a key or a title are left out", () => {
    expect(openLibraryItems([{ title: "No key" }, { key: "/works/OL1W" }, {}])).toEqual([]);
  });

  test("an empty author list or blank names are no author", () => {
    const [a, b] = openLibraryItems([
      { key: "/works/OL1W", title: "A", author_name: [] },
      { key: "/works/OL2W", title: "B", author_name: ["  ", ""] },
    ]);
    expect(a!.values.Author).toBeNull();
    expect(b!.values.Author).toBeNull();
    expect(a!.subtitle).toBe("");
  });

  test("a cover id of 0 or a negative id is no cover", () => {
    const [item] = openLibraryItems([{ key: "/works/OL1W", title: "A", cover_i: 0 }]);
    expect(item!.values.Cover).toBeNull();
    // Open Library sends -1 for "no cover" in some answers.
    const [neg] = openLibraryItems([{ key: "/works/OL1W", title: "A", cover_i: -1 }]);
    expect(neg!.values.Cover).toBeNull();
  });

  test("genres leave out shelf tags such as nyt:, and a subject repeated in another case", () => {
    expect(
      genresOf(["Fiction, general", "nyt:x=1", "Fantasy", "fantasy", "Large type books", "Horror"]),
    ).toEqual(["Fantasy", "Horror"]);
  });
});

describe("openLibrary.search", () => {
  test("asks for the fields it reads, ten at most", async () => {
    const { ctx, asked } = context({ "https://openlibrary.org/search.json": SEARCH });
    const items = await openLibrary.search!(" the hobbit ", {}, ctx);
    expect(items).toHaveLength(5);
    const url = new URL(asked[0]!);
    expect(url.searchParams.get("q")).toBe("the hobbit");
    expect(url.searchParams.get("limit")).toBe("10");
    expect(url.searchParams.get("fields")).toContain("cover_i");
    // A blank query asks nothing.
    expect(await openLibrary.search!("  ", {}, ctx)).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  test("an answer with no docs, or null docs, finds nothing", async () => {
    for (const answer of ['{"numFound":0,"docs":[]}', '{"error":"bad query"}', '{"docs":null}']) {
      const { ctx } = context({ "https://openlibrary.org/": answer });
      expect(await openLibrary.search!("x", {}, ctx)).toEqual([]);
    }
  });

  test("fails gracefully on malformed JSON, an error page or being offline", async () => {
    const broken = context({ "https://openlibrary.org/": SEARCH.slice(0, 200) });
    await expect(openLibrary.search!("x", {}, broken.ctx)).rejects.toThrow(/not JSON/);
    const down = context({ "https://openlibrary.org/": 503 });
    await expect(openLibrary.search!("x", {}, down.ctx)).rejects.toThrow("(503)");
    const offline = context({ "https://openlibrary.org/": new TypeError("Failed to fetch") });
    await expect(openLibrary.search!("x", {}, offline.ctx)).rejects.toThrow(/Could not reach/);
  });
});

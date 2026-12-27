import { describe, expect, test } from "bun:test";

import { context, json } from "./fixtures/index.ts";
import { filmTitle, wikipediaFilmItems, wikipediaFilms } from "./wikipedia-films.ts";

type Search = Parameters<typeof wikipediaFilmItems>[0];
type Entities = Parameters<typeof wikipediaFilmItems>[1];
const search = await json<Search>("wikipedia-search.json");
const claims = await json<Entities>("wikidata-claims.json");
const labels = await json<Entities>("wikidata-labels.json");

const WIKIPEDIA = "https://en.wikipedia.org/w/api.php";
const CLAIMS =
  "https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&origin=*&props=claims";
const LABELS =
  "https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&origin=*&props=labels";

describe("wikipediaFilmItems on real answers (a search for “alien”)", () => {
  const items = wikipediaFilmItems(search, claims, labels);

  test("best match first, titles without the disambiguation", () => {
    expect(items.map((i) => i.title)).toEqual([
      "Alien",
      "Alien 3",
      "Alien Resurrection",
      "Alien: Covenant",
      "Alien vs. Predator",
      "Aliens vs. Predator: Requiem",
      "Aliens",
      "The Alien Factor",
    ]);
  });

  test("poster without the tracking query, year, director, genres, minutes", () => {
    expect(items[0]).toMatchObject({
      link: "https://en.wikipedia.org/wiki/Alien_(film)",
      values: {
        Poster: ["https://upload.wikimedia.org/wikipedia/en/c/c3/Alien_movie_poster.jpg"],
        Year: 1979,
        Director: "Ridley Scott",
        Runtime: 117,
      },
      subtitle: "1979 · Ridley Scott",
      markdown:
        "![Alien](https://upload.wikimedia.org/wikipedia/en/c/c3/Alien_movie_poster.jpg)\n\n" +
        "1979 film by Ridley Scott",
    });
    expect(items[0]!.values.Genres).toEqual([
      "Horror",
      "Science fiction",
      "Thriller",
      "Body horror",
      "Science fiction horror",
    ]);
  });

  test("two directors; at most five genres, without duplicates", () => {
    expect(items[5]!.values.Director).toBe("Colin Strause, Greg Strause");
    for (const item of items) {
      const genres = item.values.Genres as string[];
      expect(genres.length).toBeLessThanOrEqual(5);
      expect(new Set(genres).size).toBe(genres.length);
    }
  });

  test("links are escaped article addresses", () => {
    expect(items[3]!.link).toBe("https://en.wikipedia.org/wiki/Alien%3A_Covenant");
  });
});

describe("wikipediaFilmItems edge cases", () => {
  test("an answer without query (no results, an API error) has no films", () => {
    expect(wikipediaFilmItems({}, {}, {})).toEqual([]);
    const error = { error: { code: "badvalue", info: "Unrecognized value" } } as Search;
    expect(wikipediaFilmItems(error, {}, {})).toEqual([]);
  });

  test("a page without Wikidata item, thumbnail, description or index", () => {
    const items = wikipediaFilmItems(
      // Real answers carry more than is read (ns, redirects when asked for).
      {
        query: {
          redirects: [{ from: "Alien (1979 film)", to: "Alien (film)" }],
          pages: [{ pageid: 1, ns: 0, title: "Heat (1995 film)" }],
        },
      } as unknown as Search,
      {},
      {},
    );
    expect(items).toEqual([
      {
        link: "https://en.wikipedia.org/wiki/Heat_(1995_film)",
        title: "Heat",
        values: { Poster: null, Year: null, Genres: null, Director: null, Runtime: null },
        markdown: "",
        subtitle: "",
      },
    ]);
  });

  test("missing infobox data at Wikidata: no-value claims, unknown labels, other units", () => {
    const [item] = wikipediaFilmItems(
      {
        query: {
          pages: [
            {
              pageid: 1,
              title: "Odd (film)",
              description: "American film",
              pageprops: { wikibase_item: "Q1" },
              thumbnail: { source: "http://upload.wikimedia.org/odd.jpg" },
            },
          ],
        },
      },
      {
        entities: {
          Q1: {
            id: "Q1",
            claims: {
              P57: [{ mainsnak: {} }, { mainsnak: { datavalue: { value: { id: "Q404" } } } }],
              P136: [{ mainsnak: { datavalue: null } }],
              P577: [
                { mainsnak: { datavalue: { value: { time: "+2003-00-00T00:00:00Z" } } } },
                { mainsnak: { datavalue: { value: { time: "+2001-05-01T00:00:00Z" } } } },
                { mainsnak: { datavalue: { value: { time: "garbage" } } } },
              ],
              // Hours, then a minute claim of zero: no running time.
              P2047: [
                {
                  mainsnak: {
                    datavalue: {
                      value: { amount: "+2", unit: "http://www.wikidata.org/entity/Q25235" },
                    },
                  },
                },
                {
                  mainsnak: {
                    datavalue: {
                      value: { amount: "+0", unit: "http://www.wikidata.org/entity/Q7727" },
                    },
                  },
                },
              ],
            },
          },
        },
      } as unknown as Entities,
      { entities: { Q404: { id: "Q404" } } },
    );
    expect(item!.values).toEqual({
      Poster: null,
      Year: 2001,
      Genres: null,
      Director: null,
      Runtime: null,
    });
    expect(item!.subtitle).toBe("2001");
  });

  test("Wikipedia's line gives the year over Wikidata's earliest premiere", () => {
    const [item] = wikipediaFilmItems(
      {
        query: {
          pages: [
            {
              pageid: 1,
              title: "X (2024 film)",
              description: "2024 film by Someone",
              pageprops: { wikibase_item: "Q1" },
            },
          ],
        },
      },
      {
        entities: {
          Q1: {
            id: "Q1",
            claims: {
              P577: [{ mainsnak: { datavalue: { value: { time: "+2023-09-01T00:00:00Z" } } } }],
            },
          },
        },
      },
      {},
    );
    expect(item!.values.Year).toBe(2024);
  });

  test("filmTitle drops the disambiguation, of up to three words before “film”", () => {
    expect(filmTitle("Dragon (2011 Hong Kong film)")).toBe("Dragon");
    expect(filmTitle("Toy Story (1995 American animated film)")).toBe("Toy Story");
    expect(filmTitle("Ran (film)")).toBe("Ran");
    expect(filmTitle("Dune (novel)")).toBe("Dune (novel)");
    expect(filmTitle("The Film (song)")).toBe("The Film (song)");
    expect(filmTitle("Star Wars (film series)")).toBe("Star Wars (film series)");
  });
});

describe("wikipediaFilms.search", () => {
  test("one Wikipedia search, then Wikidata claims and labels; no paging", async () => {
    const { ctx, asked } = context({
      [WIKIPEDIA]: JSON.stringify(search),
      [CLAIMS]: JSON.stringify(claims),
      [LABELS]: JSON.stringify(labels),
    });
    const items = await wikipediaFilms.search!("alien", {}, ctx);
    expect(items).toHaveLength(8);
    expect(asked).toHaveLength(3);
    expect(new URL(asked[0]!).searchParams.get("gsrsearch")).toBe(
      'alien hastemplate:"Infobox film"',
    );
    expect(new URL(asked[1]!).searchParams.get("ids")!.split("|")).toHaveLength(8);
    // Only the directors and genres the claims name are looked up.
    const ids = new URL(asked[2]!).searchParams.get("ids")!.split("|");
    expect(ids).toContain("Q56005");
    expect(ids).not.toContain("Q7727");
  });

  test("no results: no Wikidata requests", async () => {
    const { ctx, asked } = context({ [WIKIPEDIA]: '{"batchcomplete":true}' });
    expect(await wikipediaFilms.search!("zzzzzz", {}, ctx)).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(await wikipediaFilms.search!("   ", {}, ctx)).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  test("Wikidata failing or answering with an error still fails gracefully", async () => {
    const down = context({ [WIKIPEDIA]: JSON.stringify(search), [CLAIMS]: 500 });
    await expect(wikipediaFilms.search!("alien", {}, down.ctx)).rejects.toThrow(
      "Wikidata answered with an error (500).",
    );
    const error = context({
      [WIKIPEDIA]: JSON.stringify(search),
      [CLAIMS]: '{"error":{"code":"maxlag"}}',
      [LABELS]: '{"error":{"code":"maxlag"}}',
    });
    const items = await wikipediaFilms.search!("alien", {}, error.ctx);
    expect(items[0]!.values).toMatchObject({ Year: 1979, Director: null, Genres: null });
  });

  test("malformed JSON from Wikipedia is a SourceError", async () => {
    const { ctx } = context({ [WIKIPEDIA]: "<html>Wikimedia Error</html>" });
    await expect(wikipediaFilms.search!("alien", {}, ctx)).rejects.toThrow(
      "Wikipedia sent something that is not JSON.",
    );
  });
});

import { describe, expect, test } from "bun:test";

import type { SourceContext } from "@lydie/plugin-api/sources";

import { SourceError } from "./http.ts";
import { filmLink, letterboxd, letterboxdItems } from "./letterboxd.ts";
import { genresOf, openLibrary, openLibraryItems } from "./open-library.ts";
import { feedItems, rss } from "./rss.ts";
import { filmTitle, genreName, wikipediaFilmItems, wikipediaFilms } from "./wikipedia-films.ts";

const fixtures = new Map<string, string>();
for (const name of ["letterboxd.xml", "open-library.json", "wikipedia-films.json"]) {
  fixtures.set(name, await Bun.file(new URL(`../../test/${name}`, import.meta.url)).text());
}
const fixture = (name: string) => fixtures.get(name)!;

// A context that answers from a table of URLs (or a status) and records what was asked.
function context(answers: Record<string, string | number>) {
  const asked: string[] = [];
  const ctx: SourceContext = {
    getText: async (url) => {
      asked.push(url);
      const key = Object.keys(answers).find((k) => url.startsWith(k));
      const answer = key === undefined ? 404 : answers[key]!;
      return typeof answer === "number"
        ? { status: answer, contentType: null, text: "" }
        : { status: 200, contentType: null, text: answer };
    },
  };
  return { ctx, asked };
}

describe("Letterboxd", () => {
  test("reads films from a diary feed, newest first, one link per film, lists left out", () => {
    const items = letterboxdItems(fixture("letterboxd.xml"));
    expect(items.map((i) => [i.title, i.link])).toEqual([
      ["Paddington 2", "https://letterboxd.com/samexample/film/paddington-2/"],
      ["Paddington 2", "https://letterboxd.com/samexample/film/paddington-2/"],
      ["Spirited Away", "https://letterboxd.com/samexample/film/spirited-away/"],
    ]);
    expect(items[0]!.values).toEqual({
      Poster: ["https://a.ltrbxd.com/resized/film-poster/paddington-2.jpg?v=1"],
      Year: 2017,
      Rating: 5,
      Watched: "2026-11-27",
      Liked: true,
      Rewatch: true,
    });
    // The review becomes the page's text; "Watched on …" does not.
    expect(items[0]!.markdown).toBe(
      "![Paddington 2](https://a.ltrbxd.com/resized/film-poster/paddington-2.jpg?v=1)\n\n" +
        "Still perfect. Marmalade & manners.",
    );
    expect(items[2]!.markdown).toBe(
      "![Spirited Away](https://a.ltrbxd.com/resized/film-poster/spirited-away.jpg)",
    );
    expect(items[2]!.values.Rating).toBeNull();
  });

  test("filmLink folds rewatches into the film", () => {
    expect(filmLink("https://letterboxd.com/a/film/heat/2/")).toBe(
      "https://letterboxd.com/a/film/heat/",
    );
    expect(filmLink("https://letterboxd.com/a/film/heat/")).toBe(
      "https://letterboxd.com/a/film/heat/",
    );
  });

  test("pulls the member's feed and says what went wrong", async () => {
    const { ctx, asked } = context({
      "https://letterboxd.com/samexample/rss/": fixture("letterboxd.xml"),
    });
    expect(await letterboxd.pull!({ username: "@samexample" }, ctx)).toHaveLength(3);
    expect(asked).toEqual(["https://letterboxd.com/samexample/rss/"]);
    await expect(letterboxd.pull!({ username: "no/such" }, ctx)).rejects.toThrow(SourceError);
    await expect(letterboxd.pull!({ username: "nobody" }, ctx)).rejects.toThrow(/nothing/);
    const html = context({ "https://letterboxd.com/x/rss/": "<html>Sign in</html>" });
    await expect(letterboxd.pull!({ username: "x" }, html.ctx)).rejects.toThrow(/no public diary/);
  });
});

describe("RSS", () => {
  const FEED = `<rss><channel>
    <item><title>Episode 1</title><link>https://pod.example.com/1</link>
      <pubDate>Tue, 03 Nov 2026 10:00:00 GMT</pubDate><dc:creator>Ana</dc:creator>
      <enclosure url="https://pod.example.com/1.mp3" type="audio/mpeg"/>
      <itunes:image href="https://pod.example.com/1.jpg"/>
      <description>&lt;p&gt;Show notes&lt;/p&gt;</description></item>
    <item><title></title><link>https://pod.example.com/untitled</link></item>
  </channel></rss>`;

  test("reads entries with date, author and image (not the episode's audio)", () => {
    expect(feedItems(FEED)).toEqual([
      {
        link: "https://pod.example.com/1",
        title: "Episode 1",
        values: {
          Published: "2026-11-03",
          Author: "Ana",
          Image: ["https://pod.example.com/1.jpg"],
        },
        markdown: "![Episode 1](https://pod.example.com/1.jpg)\n\nShow notes",
        subtitle: "2026-11-03",
        image: "https://pod.example.com/1.jpg",
      },
    ]);
  });

  test("asks for an https feed", async () => {
    const { ctx } = context({ "https://pod.example.com/feed": FEED });
    expect(await rss.pull!({ url: "https://pod.example.com/feed" }, ctx)).toHaveLength(1);
    await expect(rss.pull!({ url: "http://pod.example.com/feed" }, ctx)).rejects.toThrow(/https/);
  });
});

describe("Open Library", () => {
  test("maps search results to books with cover, author, year, genres and pages", () => {
    const { docs } = JSON.parse(fixture("open-library.json"));
    const [dune] = openLibraryItems(docs);
    expect(dune).toMatchObject({
      link: "https://openlibrary.org/works/OL893414W",
      title: "Dune",
      values: {
        Cover: ["https://covers.openlibrary.org/b/id/11481354-L.jpg"],
        Author: "Frank Herbert",
        Year: 1965,
        Pages: 604,
      },
      subtitle: "Frank Herbert · 1965",
    });
    expect(dune!.values.Genres).toEqual([
      "Fiction",
      "Science fiction",
      "American literature",
      "American Science fiction",
    ]);
  });

  test("genresOf keeps short, plain subjects", () => {
    expect(
      genresOf(["Fiction, general", "nyt:x=1", "Fantasy", "fantasy", "Large type books", "Horror"]),
    ).toEqual(["Fantasy", "Horror"]);
  });

  test("searches by title", async () => {
    const { ctx, asked } = context({
      "https://openlibrary.org/search.json": fixture("open-library.json"),
    });
    expect((await openLibrary.search!("dune herbert", {}, ctx))[0]!.title).toBe("Dune");
    expect(asked[0]).toContain("q=dune%20herbert");
    expect(await openLibrary.search!("  ", {}, ctx)).toEqual([]);
  });
});

describe("Films (Wikipedia)", () => {
  const { search, claims, labels } = JSON.parse(fixture("wikipedia-films.json"));

  test("maps films with poster, year, genres, director and running time, best match first", () => {
    const items = wikipediaFilmItems(search, claims, labels);
    expect(items.map((i) => i.title)).toEqual(["Dune", "Dune: Part Two", "Dune"]);
    expect(items[0]).toMatchObject({
      link: "https://en.wikipedia.org/wiki/Dune_(2021_film)",
      values: {
        Poster: ["https://upload.wikimedia.org/wikipedia/en/8/8e/Dune_%282021_film%29.jpg"],
        Year: 2021,
        Director: "Denis Villeneuve",
        Runtime: 155,
      },
      subtitle: "2021 · Denis Villeneuve",
    });
    expect(items[0]!.values.Genres).toContain("Science fiction");
    // "2024 film by …": the description's year, not Wikidata's earliest premiere.
    expect(items[1]!.values.Year).toBe(2024);
    expect(items[2]!.values.Director).toBe("David Lynch");
  });

  test("names", () => {
    expect(filmTitle("Dune (2021 film)")).toBe("Dune");
    expect(filmTitle("Heat (film)")).toBe("Heat");
    expect(filmTitle("Alien (American film)")).toBe("Alien");
    expect(filmTitle("Dune: Part Two")).toBe("Dune: Part Two");
    expect(genreName("science fiction film")).toBe("Science fiction");
  });

  test("searches Wikipedia, then Wikidata for the claims and their labels", async () => {
    const { ctx, asked } = context({
      "https://en.wikipedia.org/w/api.php": JSON.stringify(search),
      "https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&origin=*&props=claims":
        JSON.stringify(claims),
      "https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&origin=*&props=labels":
        JSON.stringify(labels),
    });
    const items = await wikipediaFilms.search!("dune", {}, ctx);
    expect(items[0]!.values.Director).toBe("Denis Villeneuve");
    expect(asked).toHaveLength(3);
    expect(decodeURIComponent(asked[0]!)).toContain('dune hastemplate:"Infobox film"');
  });
});

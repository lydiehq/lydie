import { describe, expect, test } from "bun:test";

import { context, fixture, json } from "./fixtures/index.ts";
import { gameGenre, gameTitle, wikipediaGameItems, wikipediaGames } from "./wikipedia-games.ts";

type Search = Parameters<typeof wikipediaGameItems>[0];
type Entities = Parameters<typeof wikipediaGameItems>[1];
const search = await json<Search>("wikipedia-games-search.json");
const claims = await json<Entities>("wikidata-games-claims.json");
const labels = await json<Entities>("wikidata-games-labels.json");

describe("wikipediaGameItems on real answers (a search for “zelda”)", () => {
  const items = wikipediaGameItems(search, claims, labels);

  test("best match first, titles without the disambiguation", () => {
    expect(items.map((i) => i.title)).toEqual([
      "The Legend of Zelda LCD games",
      "Satellaview games from The Legend of Zelda series",
      "The Legend of Zelda: Oracle of Seasons and Oracle of Ages",
      "The Legend of Zelda: Breath of the Wild",
      "The Legend of Zelda",
      "The Legend of Zelda: Ocarina of Time",
      "Zelda II: The Adventure of Link",
      "The Legend of Zelda: Link's Awakening",
    ]);
    expect(items[4]!.link).toBe("https://en.wikipedia.org/wiki/The_Legend_of_Zelda_(video_game)");
  });

  test("cover, the year Wikipedia says, developers, genres and platforms by name", () => {
    expect(items[3]).toMatchObject({
      values: {
        Cover: [
          "https://upload.wikimedia.org/wikipedia/en/c/c6/The_Legend_of_Zelda_Breath_of_the_Wild.jpg",
        ],
        Year: 2017,
        Genres: ["Action-adventure", "Role-playing", "Post-apocalyptic"],
        Developer: "Nintendo Entertainment Planning & Development, Monolith Soft Inc.",
        Platforms: ["Wii U"],
      },
      subtitle: "2017 · Nintendo Entertainment Planning & Development, Monolith Soft Inc.",
    });
    expect(items[3]!.markdown).toEndWith("\n\n2017 video game");
  });

  test("a game with twelve release dates keeps its first year; at most six platforms", () => {
    expect(items[5]!.values.Year).toBe(1998);
    expect(items[5]!.values.Platforms).toEqual([
      "Nintendo 64",
      "Nintendo GameCube",
      "Wii",
      "Virtual Console",
      "Nintendo 3DS",
      "iQue Player",
    ]);
  });

  test("titles and genres are cleaned", () => {
    expect(gameTitle("Prey (2017 video game)")).toBe("Prey");
    expect(gameTitle("Hades (video game)")).toBe("Hades");
    expect(gameTitle("The Last of Us")).toBe("The Last of Us");
    expect(gameGenre("role-playing video game")).toBe("Role-playing");
    expect(gameGenre("roguelike")).toBe("Roguelike");
  });
});

describe("wikipediaGames.search", () => {
  test("asks Wikipedia for game articles, then Wikidata for claims and labels", async () => {
    const { ctx, asked } = context({
      "https://en.wikipedia.org/w/api.php": await fixture("wikipedia-games-search.json"),
      "https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&origin=*&props=claims":
        await fixture("wikidata-games-claims.json"),
      "https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&origin=*&props=labels":
        await fixture("wikidata-games-labels.json"),
    });
    const items = await wikipediaGames.search!(" zelda ", {}, ctx);
    expect(items).toHaveLength(8);
    expect(asked).toHaveLength(3);
    expect(decodeURIComponent(asked[0]!)).toContain(
      'gsrsearch=zelda hastemplate:"Infobox video game"',
    );
  });

  test("an empty query asks nothing", async () => {
    const { ctx, asked } = context({});
    expect(await wikipediaGames.search!("  ", {}, ctx)).toEqual([]);
    expect(asked).toEqual([]);
  });
});

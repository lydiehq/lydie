import { describe, expect, test } from "bun:test";

import { context, fixture, json } from "./fixtures/index.ts";
import { itunesAlbumItems, itunesAlbums } from "./itunes-albums.ts";

type Answer = { results: Parameters<typeof itunesAlbumItems>[0] };
const { results } = await json<Answer>("itunes-albums.json");

describe("itunesAlbumItems on a real search answer (“in rainbows”)", () => {
  const items = itunesAlbumItems(results);

  test("cover at a size worth keeping, artist, year, genre, tracks; the link without the marker", () => {
    expect(items[0]).toEqual({
      link: "https://music.apple.com/us/album/in-rainbows/1109714933",
      title: "In Rainbows",
      values: {
        Cover: [
          "https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/dd/50/c7/dd50c790-99ac-d3d0-5ab8-e3891fb8fd52/634904032463.png/600x600bb.jpg",
        ],
        Artist: "Radiohead",
        Year: 2007,
        Genres: ["Alternative"],
        Tracks: 10,
      },
      markdown:
        "![In Rainbows](https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/dd/50/c7/dd50c790-99ac-d3d0-5ab8-e3891fb8fd52/634904032463.png/600x600bb.jpg)",
      subtitle: "Radiohead · 2007",
      image:
        "https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/dd/50/c7/dd50c790-99ac-d3d0-5ab8-e3891fb8fd52/634904032463.png/200x200bb.jpg",
    });
  });

  test("an EP or a single says so under its title, not in it", () => {
    const kinds = items.filter((i) => /· (EP|Single)$/.test(i.subtitle ?? ""));
    expect(kinds.length).toBeGreaterThan(0);
    for (const item of items) expect(item.title).not.toMatch(/ - (EP|Single)$/);
  });

  test("an album without an address, or artwork at another size, is handled", () => {
    expect(itunesAlbumItems([{ collectionName: "No address" }])).toEqual([]);
    const [item] = itunesAlbumItems([
      {
        collectionName: "Odd art",
        collectionViewUrl: "https://music.apple.com/us/album/odd/1?uo=4",
        artworkUrl100: "https://example.com/art.jpg",
      },
    ]);
    expect(item).toMatchObject({ link: "https://music.apple.com/us/album/odd/1", markdown: "" });
    expect(item!.values.Cover).toBeNull();
    expect(item!.image).toBeUndefined();
  });
});

describe("itunesAlbums.search", () => {
  test("asks for albums only", async () => {
    const { ctx, asked } = context({
      "https://itunes.apple.com/search": await fixture("itunes-albums.json"),
    });
    expect(await itunesAlbums.search!(" in rainbows ", {}, ctx)).toHaveLength(5);
    expect(asked).toEqual([
      "https://itunes.apple.com/search?term=in%20rainbows&entity=album&limit=8",
    ]);
  });

  test("an empty query asks nothing", async () => {
    const { ctx, asked } = context({});
    expect(await itunesAlbums.search!("", {}, ctx)).toEqual([]);
    expect(asked).toEqual([]);
  });
});

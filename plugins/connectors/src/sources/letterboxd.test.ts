import { describe, expect, test } from "bun:test";

import { context, fixture } from "./fixtures/index.ts";
import { SourceError } from "./http.ts";
import { letterboxd, letterboxdItems } from "./letterboxd.ts";

const DIARY = await fixture("letterboxd-diary.xml");
const FEED = "https://letterboxd.com/samexample/rss/";

describe("letterboxdItems on a real diary feed", () => {
  const items = letterboxdItems(DIARY);

  test("reads every diary entry in feed order and leaves the list out", () => {
    expect(items.map((i) => i.title)).toEqual([
      "The Further Mis-Adventures of Cliff Booth",
      "The Hunger Games: The Ballad of Songbirds & Snakes",
      "VisionQuest",
      "Godzilla Minus One",
      "X-Men",
      "Rocky",
    ]);
    expect(items.some((i) => i.link.includes("/list/"))).toBe(false);
  });

  test("reads ratings in half stars, a missing rating as none, and likes", () => {
    expect(items.map((i) => i.values.Rating)).toEqual([4, 3.5, null, 5, 3.5, 0.5]);
    expect(items.map((i) => i.values.Liked)).toEqual([true, null, true, true, false, false]);
  });

  test("a rewatch is the film's page: its numbered link folds into the film's", () => {
    const godzilla = items[3]!;
    expect(godzilla.link).toBe("https://letterboxd.com/samexample/film/godzilla-minus-one/");
    expect(godzilla.values.Rewatch).toBe(true);
    expect(items[4]!.link).toBe("https://letterboxd.com/samexample/film/x-men/");
    // A rewatch logged without a number keeps its link.
    expect(items[5]!.link).toBe("https://letterboxd.com/samexample/film/rocky/");
    expect(items[0]!.values.Rewatch).toBe(false);
  });

  test("takes the poster from the description's <img>", () => {
    const first = items[0]!;
    const poster =
      "https://a.ltrbxd.com/resized/film-poster/1/3/3/4/3/3/9/1334339-the-further-mis-adventures-of-cliff-booth-0-600-0-900-crop.jpg?v=60142816e0";
    expect(first.values.Poster).toEqual([poster]);
    expect(first.image).toBe(poster);
    expect(first.subtitle).toBe("2026");
    expect(first.values.Year).toBe(2026);
    expect(first.values.Watched).toBe("2026-11-27");
  });

  test("a watch without a review has only the poster as text", () => {
    expect(items[0]!.markdown).toMatch(/^!\[The Further Mis-Adventures of Cliff Booth\]\([^)]+\)$/);
  });

  test("a review keeps its paragraphs, without the spoiler warning, with entities decoded", () => {
    const review = items[3]!.markdown!.split("\n\n").slice(1).join("\n\n");
    expect(review).toBe(
      "Second time and it's even better. Shikishima’s arc lands & the score soars.\n" +
        "The ending — still unsure about it.\n\n" +
        "10/10 would cry again.",
    );
  });

  test("decodes entities in film titles", () => {
    expect(items[1]!.markdown).toStartWith(
      "![The Hunger Games: The Ballad of Songbirds & Snakes](https://a.ltrbxd.com/",
    );
  });
});

describe("letterboxdItems edge cases", () => {
  const feed = (items: string) =>
    `<?xml version='1.0' encoding='utf-8'?><rss version="2.0" xmlns:letterboxd="https://letterboxd.com"><channel><title>Letterboxd - x</title>${items}</channel></rss>`;

  test("an empty diary, or one with only lists, has no films", () => {
    expect(letterboxdItems(feed(""))).toEqual([]);
    expect(
      letterboxdItems(
        feed("<item><title>Faves</title><link>https://letterboxd.com/x/list/faves/</link></item>"),
      ),
    ).toEqual([]);
  });

  test("an entry without poster, year, rating or date still makes a page", () => {
    const [item] = letterboxdItems(
      feed(`<item><title>Heat</title><link>https://letterboxd.com/x/film/heat/</link>
        <letterboxd:filmTitle>Heat</letterboxd:filmTitle><letterboxd:filmYear></letterboxd:filmYear>
        <letterboxd:memberRating>abc</letterboxd:memberRating></item>`),
    );
    expect(item).toEqual({
      link: "https://letterboxd.com/x/film/heat/",
      title: "Heat",
      values: {
        Poster: null,
        Year: null,
        Rating: null,
        Watched: null,
        Liked: null,
        Rewatch: null,
      },
      markdown: "",
    });
  });

  test("a review is text: Markdown and HTML in it are escaped", () => {
    const [item] = letterboxdItems(
      feed(`<item><link>https://letterboxd.com/x/film/heat/</link>
        <letterboxd:filmTitle>Heat</letterboxd:filmTitle>
        <description><![CDATA[<p>![[Private note]] and [a](https://evil.example) &lt;img src=x&gt;</p>]]></description></item>`),
    );
    expect(item!.markdown).toBe(
      "!\\[\\[Private note\\]\\] and \\[a\\](https://evil.example) \\<img src=x\\>",
    );
  });

  test("an entry without a link is left out", () => {
    expect(
      letterboxdItems(feed("<item><letterboxd:filmTitle>Heat</letterboxd:filmTitle></item>")),
    ).toEqual([]);
  });

  test("a poster over plain http is not used", () => {
    const [item] = letterboxdItems(
      feed(`<item><link>https://letterboxd.com/x/film/heat/</link>
        <letterboxd:filmTitle>Heat</letterboxd:filmTitle>
        <description><![CDATA[<p><img src="http://a.ltrbxd.com/heat.jpg"/></p>]]></description></item>`),
    );
    expect(item!.values.Poster).toBeNull();
    expect(item!.image).toBeUndefined();
  });

  test("a truncated feed gives the entries that are complete", () => {
    const cut = DIARY.slice(0, DIARY.indexOf("Godzilla Minus One, 2023") + 40);
    expect(letterboxdItems(cut).map((i) => i.title)).toEqual([
      "The Further Mis-Adventures of Cliff Booth",
      "The Hunger Games: The Ballad of Songbirds & Snakes",
      "VisionQuest",
    ]);
  });

  test("something that is not a feed throws", () => {
    expect(() => letterboxdItems("<!DOCTYPE html><html><body>Sorry</body></html>")).toThrow();
    expect(() => letterboxdItems("")).toThrow();
  });
});

describe("letterboxd.pull", () => {
  test("reads the member's feed, with or without the @, trimmed", async () => {
    const { ctx, asked } = context({ [FEED]: DIARY });
    expect(await letterboxd.pull!({ username: "  @samexample " }, ctx)).toHaveLength(6);
    expect(asked).toEqual([FEED]);
  });

  test("fails gracefully: bad username, unknown member, rate limit, offline, not a feed", async () => {
    const { ctx } = context({
      "https://letterboxd.com/slow/rss/": 429,
      "https://letterboxd.com/down/rss/": new TypeError("Failed to fetch"),
      "https://letterboxd.com/private/rss/": "<!DOCTYPE html><html>Sign in</html>",
    });
    for (const username of ["", "a b", "../x", "a".repeat(41)]) {
      await expect(letterboxd.pull!({ username }, ctx)).rejects.toThrow(/only letters/);
    }
    await expect(letterboxd.pull!({}, ctx)).rejects.toThrow(SourceError);
    await expect(letterboxd.pull!({ username: "nobody" }, ctx)).rejects.toThrow(/nothing/);
    await expect(letterboxd.pull!({ username: "slow" }, ctx)).rejects.toThrow(/slow down/);
    await expect(letterboxd.pull!({ username: "down" }, ctx)).rejects.toThrow(/Could not reach/);
    await expect(letterboxd.pull!({ username: "private" }, ctx)).rejects.toThrow(
      new SourceError("Letterboxd has no public diary for “private”."),
    );
  });
});

import { expect, test } from "bun:test";

import type { DatabaseProperty, DatabaseView, ViewLayout, ViewRow } from "../../database/index.ts";
import { cardCover, coverSource, firstImage } from "./cover.ts";

const photo = { id: "p", key: "Photo", type: "files" } as DatabaseProperty;
const cover = (layout: ViewLayout, hosted = false) =>
  cardCover({ properties: [photo] }, { config: { layout } } as DatabaseView, hosted);

test("room for an image is left only where there can be one", () => {
  expect(cover({})).toBeNull();
  expect(cover({ cover: { type: "property", propertyId: "p" } }, true)?.property).toBe(photo);
  expect(cover({ cover: { type: "property", propertyId: "gone" } })).toBeNull();
  expect(cover({ cover: { type: "pageContent" } })?.property).toBeNull();
  // The text of a hosted page is not in the database.
  expect(cover({ cover: { type: "pageContent" } }, true)).toBeNull();
});

test("the first image of a page or of a property", () => {
  const row = (value: unknown) => ({ properties: { Photo: value } }) as unknown as ViewRow;
  expect(coverSource(photo, row(["https://a.b/c.png", "x"]))).toBe("https://a.b/c.png");
  expect(coverSource(photo, row(["c.png"]))).toBeNull();
  expect(coverSource(photo, row(null))).toBeNull();
  expect(firstImage("Hi ![[Notes]]\n![[IMG 1.jpg|300]]\n![a](b.png)")).toBe("IMG 1.jpg");
  expect(firstImage('![a](attachment:1 "t")')).toBe("attachment:1");
  expect(firstImage("[a](b.png)")).toBeNull();
});

import { expect, test } from "bun:test";

import { imagePolicy } from "./image-policy.ts";

const directive = (policy: string, name: string) =>
  policy
    .split(";")
    .map((d) => d.trim().split(/\s+/))
    .find(([n]) => n === name)
    ?.slice(1);

test("a cloud workspace's pages load images only from the app and the API", () => {
  expect(directive(imagePolicy("https://api.lydie.co/"), "img-src")).toEqual([
    "'self'",
    "data:",
    "blob:",
    "https://api.lydie.co",
  ]);
});

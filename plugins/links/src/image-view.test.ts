import { expect, test } from "bun:test";

import { imageSource } from "./image-view.ts";

const id = "01a22829-018b-74e7-a3c2-b48441ad945b";

test("an attachment: src is resolved by id", () => {
  expect(imageSource(`attachment:${id}`)).toEqual({ attachmentId: id });
});

test("an API attachment URL is resolved by id", () => {
  expect(imageSource(`https://api.lydie.co/v1/attachments/${id}/content?sig=x`)).toEqual({
    attachmentId: id,
  });
});

test("any other src is shown as is", () => {
  expect(imageSource("https://example.com/a.png")).toEqual({ url: "https://example.com/a.png" });
  expect(imageSource("chart.png")).toEqual({ url: "chart.png" });
});

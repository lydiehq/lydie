import { expect, test } from "bun:test";

import { readImageAlias, splitImageAlt } from "@lydie/markdown/image-size";
import { imageText } from "@lydie/plume/commands";

// The engine cannot import @lydie/markdown, which writes the width and alignment.
test("an image's text is what @lydie/markdown reads beside its width and alignment", () => {
  const values = ["", "cat", "300", "right", "cat|300", "cat|right|300", "cat|right|300x200"];
  values.push("cat|300|right", "cat|0", "right|center", "a|b|Left", "cat| 40 ", "300|300");
  for (const value of values) {
    expect([value, imageText(value, 0)]).toEqual([value, readImageAlias(value).alt]);
    expect([value, imageText(value, 1)]).toEqual([value, splitImageAlt(value).alt]);
  }
});

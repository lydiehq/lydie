import { expect, test } from "bun:test";

import { FOLDED_LETTERS, foldText } from "./fold-text.ts";

test.each([
  ["Zoe", "zoe"],
  ["ÅRHUS", "arhus"],
  ["Århus", "arhus"],
  ["Émile", "emile"],
  ["Ørsted", "orsted"],
  ["Ængel", "aengel"],
  ["Straße", "strasse"],
  ["Œuvre", "oeuvre"],
  ["Þór Ðað", "thor dad"],
  ["ŁÓDŹ", "lodz"],
  ["İstanbul ısı", "istanbul isi"],
  ["Žižek Șerban ŐŰ", "zizek serban ou"],
])("%s folds to %s", (text, folded) => {
  expect(foldText(text)).toBe(folded);
});

test("letters outside the table stay as they are", () => {
  expect(foldText("ΑΒΓ Жук 漢字 😀 × ÷ E\u0301\tX")).toBe("ΑΒΓ Жук 漢字 😀 × ÷ e\u0301\tx");
});

test("every letter of Latin-1 and Latin Extended-A folds", () => {
  const missing: string[] = [];
  for (let code = 0xc0; code <= 0x17f; code++) {
    const letter = String.fromCodePoint(code);
    if (letter !== "×" && letter !== "÷" && !FOLDED_LETTERS.has(letter)) missing.push(letter);
  }
  expect(missing).toEqual([]);
});

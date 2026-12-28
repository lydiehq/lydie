import { describe, expect, it } from "bun:test";

import {
  clean,
  cleanIngredient,
  decodeEntities,
  formatDuration,
  fraction,
  friendlyQuantity,
} from "./recipe-text.ts";

describe("decodeEntities", () => {
  it("decodes numeric, hex and named entities, and leaves unknown ones", () => {
    expect(decodeEntities("It&#8217;s &#x2019;n&rsquo; 180&deg;C, &frac12; cup")).toBe(
      "It’s ’n’ 180°C, ½ cup",
    );
    expect(
      decodeEntities("Cr&egrave;me br&ucirc;l&eacute;e &Eacute;t&eacute; na&iuml;ve &ccedil;a"),
    ).toBe("Crème brûlée Été naïve ça");
    expect(decodeEntities("&amp;nbsp; &bogus; &#0; & alone")).toBe("&nbsp; &bogus; &#0; & alone");
  });
});

describe("clean", () => {
  it("drops inline tags without leaving a space, and separates block tags", () => {
    expect(clean('(preferably <a href="/stock">homemade</a>), divided')).toBe(
      "(preferably homemade), divided",
    );
    expect(clean("<p>Mix.</p><p>Bake.</p>")).toBe("Mix. Bake.");
    expect(clean("&lt;b&gt;bold&lt;/b&gt; &amp;amp; more")).toBe("bold & more");
  });

  it("closes the gaps a site's own stripping left, but keeps French spacing", () => {
    expect(clean("broth (preferably homemade ), divided")).toBe(
      "broth (preferably homemade), divided",
    );
    expect(clean("onion ( diced ) , chopped .")).toBe("onion (diced), chopped.");
    expect(clean("Ajouter : sel ; poivre !")).toBe("Ajouter : sel ; poivre !");
    expect(clean("a .5 cup")).toBe("a .5 cup");
  });
});

describe("fraction", () => {
  it("writes cooking fractions and refuses odd decimals", () => {
    expect(fraction(0.5)).toBe("½");
    expect(fraction(0.333)).toBe("⅓");
    expect(fraction(0.67)).toBe("⅔");
    expect(fraction(1.5)).toBe("1½");
    expect(fraction(2.25)).toBe("2¼");
    expect(fraction(0.125)).toBe("⅛");
    expect(fraction(2)).toBe("2");
    expect(fraction(0.3)).toBeNull();
    expect(fraction(2.45)).toBeNull();
  });
});

describe("friendlyQuantity", () => {
  it("turns a leading decimal into a fraction for cups, spoons and counts", () => {
    expect(friendlyQuantity("0.5 teaspoon salt")).toBe("½ teaspoon salt");
    expect(friendlyQuantity("0.333 cup milk")).toBe("⅓ cup milk");
    expect(friendlyQuantity("1.5 cups flour")).toBe("1½ cups flour");
    expect(friendlyQuantity("0.5 onion, diced")).toBe("½ onion, diced");
    expect(friendlyQuantity("0.5-1 teaspoon chili flakes")).toBe("½-1 teaspoon chili flakes");
    expect(friendlyQuantity("0,5 TL Salz")).toBe("½ TL Salz");
  });

  it("leaves metric amounts, odd decimals and anything not a leading quantity", () => {
    expect(friendlyQuantity("1.5 kg potatoes")).toBe("1.5 kg potatoes");
    expect(friendlyQuantity("0.5 Liter Milch")).toBe("0.5 Liter Milch");
    expect(friendlyQuantity("2.5 cm ginger")).toBe("2.5 cm ginger");
    expect(friendlyQuantity("0.3 cup oil")).toBe("0.3 cup oil");
    expect(friendlyQuantity("1,500 g flour")).toBe("1,500 g flour");
    expect(friendlyQuantity("salt, 0.5 teaspoon")).toBe("salt, 0.5 teaspoon");
    expect(friendlyQuantity("1 1/2 cups")).toBe("1 1/2 cups");
  });
});

describe("cleanIngredient", () => {
  it("tidies what recipe plugins leave in ingredient lines", () => {
    expect(cleanIngredient("4  chicken thighs, bone-in ((~250g/8oz each) (Note 1))")).toBe(
      "4 chicken thighs, bone-in (~250g/8oz each) (Note 1)",
    );
    expect(cleanIngredient("400g / 14oz  white mushrooms (, sliced 6mm)")).toBe(
      "400g / 14oz white mushrooms (sliced 6mm)",
    );
    expect(cleanIngredient("1 lb. chicken breast (boneless &amp; skinless, $2.57**)")).toBe(
      "1 lb. chicken breast (boneless & skinless, $2.57**)",
    );
    expect(cleanIngredient("0.25 cup sugar () , divided")).toBe("¼ cup sugar, divided");
  });
});

describe("formatDuration", () => {
  it("reads ISO 8601 durations into hours and minutes", () => {
    expect(formatDuration("PT45M")).toBe("45 min");
    expect(formatDuration("PT2H")).toBe("2 h");
    expect(formatDuration("PT745M")).toBe("12 h 25 min");
    expect(formatDuration("P0DT1H")).toBe("1 h");
    expect(formatDuration("P1DT30M")).toBe("24 h 30 min");
    expect(formatDuration("P2DT3H")).toBe("2 d 3 h");
    expect(formatDuration("PT1H30M45S")).toBe("1 h 31 min");
    expect(formatDuration("PT0.5H")).toBe("30 min");
  });

  it("says nothing for a zero or empty duration, and reads plain words", () => {
    expect(formatDuration("PT0S")).toBe("");
    expect(formatDuration("PT")).toBe("");
    expect(formatDuration("P")).toBe("");
    expect(formatDuration("30 minutes")).toBe("30 min");
    expect(formatDuration("1 hour 15 mins")).toBe("1 h 15 min");
    expect(formatDuration("2 Std. 10 Min.")).toBe("2 h 10 min");
    expect(formatDuration("about an hour")).toBe("");
  });
});

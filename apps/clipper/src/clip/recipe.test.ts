import { describe, expect, it } from "bun:test";

import { findRecipe, formatDuration, recipeMarkdown } from "./recipe.ts";

const recipe = {
  "@context": "https://schema.org",
  "@type": ["Recipe", "NewsArticle"],
  name: "Weeknight dal",
  description: "Lentils, <b>slowly</b> &amp; simply.",
  image: [{ "@type": "ImageObject", url: "https://example.com/dal.jpg" }],
  recipeIngredient: ["200 g red lentils", "1 onion", "- 2 cloves garlic"],
  recipeInstructions: [
    { "@type": "HowToStep", text: "Rinse the lentils." },
    {
      "@type": "HowToSection",
      name: "Tadka",
      itemListElement: [{ "@type": "HowToStep", text: "Fry the spices." }, "2. Pour over."],
    },
  ],
  recipeYield: ["4", "4 servings"],
  totalTime: "PT1H5M",
  recipeCuisine: "Indian",
  author: { "@type": "Person", name: "Sam" },
};

describe("findRecipe", () => {
  it("reads schema.org/Recipe JSON-LD", () => {
    expect(findRecipe([{ "@type": "WebSite" }, recipe])).toEqual({
      name: "Weeknight dal",
      description: "Lentils, slowly & simply.",
      image: "https://example.com/dal.jpg",
      ingredients: ["200 g red lentils", "1 onion", "- 2 cloves garlic"],
      sections: [
        { name: "", steps: ["Rinse the lentils."] },
        { name: "Tadka", steps: ["Fry the spices.", "2. Pour over."] },
      ],
      servings: "4",
      totalTime: "1 h 5 min",
      cuisine: "Indian",
      author: "Sam",
    });
  });

  it("splits one string of steps into lines, and skips a recipe with nothing in it", () => {
    const steps = findRecipe([{ "@type": "Recipe", name: "x", recipeInstructions: "Mix.\nBake." }]);
    expect(steps?.sections).toEqual([{ name: "", steps: ["Mix.", "Bake."] }]);
    expect(findRecipe([{ "@type": "Recipe", name: "Empty" }])).toBeNull();
    expect(findRecipe([{ "@type": "Article" }])).toBeNull();
  });

  it("formats ISO 8601 durations", () => {
    expect(formatDuration("PT45M")).toBe("45 min");
    expect(formatDuration("PT2H")).toBe("2 h");
    expect(formatDuration("P1DT30M")).toBe("24 h 30 min");
    expect(formatDuration("about an hour")).toBe("about an hour");
  });
});

describe("recipeMarkdown", () => {
  it("writes ingredients as a checklist and steps as numbered lists", () => {
    expect(recipeMarkdown(findRecipe([recipe])!)).toBe(
      [
        "![](https://example.com/dal.jpg)",
        "Lentils, slowly & simply.",
        "## Ingredients",
        "- [ ] 200 g red lentils\n- [ ] 1 onion\n- [ ] \\- 2 cloves garlic",
        "## Steps",
        "1. Rinse the lentils.",
        "### Tadka",
        "1. Fry the spices.\n2. 2\\. Pour over.",
      ].join("\n\n") + "\n",
    );
  });
});

import { describe, expect, it } from "bun:test";

import { parse } from "@lydie/markdown";

import { readRecipeCard } from "../page/recipe-card.ts";
import { findRecipe, groupIngredients, type RecipeContext, recipeMarkdown } from "./recipe.ts";

// Real pages, cut down: the Recipe JSON-LD (plus the page's URL, title and og:image) and, where
// the site has one, its recipe card's markup.
async function fixture(name: string): Promise<{ jsonLd: unknown[]; context: RecipeContext }> {
  const dir = `${import.meta.dir}/../../test/fixtures/recipes`;
  const page = await Bun.file(`${dir}/${name}.json`).json();
  const card = Bun.file(`${dir}/${name}.card.html`);
  const context: RecipeContext = { url: page.url, title: page.title, image: page.image };
  if (await card.exists()) {
    const doc = new DOMParser().parseFromString(await card.text(), "text/html");
    context.card = readRecipeCard(doc, (html) => html);
  }
  return { jsonLd: page.jsonLd, context };
}

async function clip(name: string) {
  const { jsonLd, context } = await fixture(name);
  const recipe = findRecipe(jsonLd, context)!;
  return { recipe, markdown: recipeMarkdown(recipe) };
}

const dal = {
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
    expect(findRecipe([{ "@type": "WebSite" }, dal])).toEqual({
      name: "Weeknight dal",
      description: "Lentils, slowly & simply.",
      image: "https://example.com/dal.jpg",
      video: "",
      ingredients: [{ name: "", items: ["200 g red lentils", "1 onion", "- 2 cloves garlic"] }],
      sections: [
        { name: "", steps: [{ title: "", text: "Rinse the lentils.", image: "" }] },
        {
          name: "Tadka",
          steps: [
            { title: "", text: "Fry the spices.", image: "" },
            { title: "", text: "Pour over.", image: "" },
          ],
        },
      ],
      servings: "4",
      prepTime: "",
      cookTime: "",
      totalTime: "1 h 5 min",
      category: "",
      cuisine: "Indian",
      calories: null,
      rating: null,
      nutrition: [],
      author: "Sam",
    });
  });

  it("skips a recipe with nothing in it", () => {
    expect(findRecipe([{ "@type": "Recipe", name: "Empty" }])).toBeNull();
    expect(findRecipe([{ "@type": "Article" }])).toBeNull();
  });

  it("finds a recipe in @graph or mainEntity, and resolves @id references", () => {
    const graph = {
      "@graph": [
        {
          "@type": "WebPage",
          mainEntity: {
            "@type": "Recipe",
            name: "A",
            recipeIngredient: ["x"],
            author: { "@id": "#p" },
            image: { "@id": "#i" },
          },
        },
        { "@type": "Person", "@id": "#p", name: "Ana" },
        { "@type": "ImageObject", "@id": "#i", url: "https://e.com/a.jpg", width: 800 },
      ],
    };
    const recipe = findRecipe([graph]);
    expect(recipe?.author).toBe("Ana");
    expect(recipe?.image).toBe("https://e.com/a.jpg");
  });

  it("picks the page's own recipe from a roundup, by URL, then by title, else the first", () => {
    const recipes = ["Pancakes", "Waffles", "Crêpes"].map((name, i) => ({
      "@type": "Recipe",
      name,
      url: `https://e.com/${name.toLowerCase()}`,
      recipeIngredient: [`${i}`],
    }));
    expect(findRecipe(recipes, { url: "https://www.e.com/waffles/#jump" })?.name).toBe("Waffles");
    expect(
      findRecipe(recipes, { url: "https://e.com/roundup", title: "Crêpes Recipe" })?.name,
    ).toBe("Crêpes");
    expect(findRecipe(recipes, { url: "https://e.com/roundup", title: "Best brunch" })?.name).toBe(
      "Pancakes",
    );
  });

  it("titles a step only with a real name, and strips the site's own numbering", () => {
    const recipe = findRecipe([
      {
        "@type": "Recipe",
        recipeInstructions: [
          {
            "@type": "HowToStep",
            name: "Add seasoning",
            text: "In a medium bowl, combine the chicken and the cajun seasoning mix.",
          },
          { "@type": "HowToStep", name: "Rinse the beans.", text: "Rinse the beans." },
          {
            "@type": "HowToStep",
            name: "Season and flour the chicken, then brown in oil and…",
            text: "Season and flour the chicken, then brown in oil and butter. Remove.",
          },
          { "@type": "HowToStep", text: "Step 4: Bake for 20 minutes." },
          { "@type": "HowToStep", text: "5) Rest." },
          { "@type": "HowToStep", text: "2 eggs go in last." },
        ],
      },
    ]);
    expect(recipe?.sections[0]?.steps.map((s) => [s.title, s.text])).toEqual([
      ["Add seasoning", "In a medium bowl, combine the chicken and the cajun seasoning mix."],
      ["", "Rinse the beans."],
      ["", "Season and flour the chicken, then brown in oil and butter. Remove."],
      ["", "Bake for 20 minutes."],
      ["", "Rest."],
      ["", "2 eggs go in last."],
    ]);
  });

  it("splits instructions given as one HTML or text string", () => {
    const steps = (value: string) =>
      findRecipe([{ "@type": "Recipe", recipeInstructions: value }])?.sections[0]?.steps.map(
        (s) => s.text,
      );
    expect(steps("Mix.\nBake.")).toEqual(["Mix.", "Bake."]);
    expect(steps("<ol><li>Mix <b>well</b>.</li><li>Bake.</li></ol>")).toEqual([
      "Mix well.",
      "Bake.",
    ]);
    expect(steps("<p>1. Mix.</p><p>2. Bake.</p>")).toEqual(["Mix.", "Bake."]);
    expect(
      steps("&lt;ol&gt;&lt;li&gt;Mix.&lt;/li&gt;&lt;li&gt;Bake.&lt;/li&gt;&lt;/ol&gt;"),
    ).toEqual(["Mix.", "Bake."]);
  });

  it("gives a section inside a section a part of its own, and drops a lone section's name", () => {
    const recipe = findRecipe([
      {
        "@type": "Recipe",
        recipeInstructions: [
          {
            "@type": "HowToSection",
            name: "Cake",
            itemListElement: [
              { "@type": "HowToStep", text: "Whisk." },
              {
                "@type": "HowToSection",
                name: "Frosting",
                itemListElement: [{ "@type": "HowToStep", text: "Beat." }],
              },
            ],
          },
        ],
      },
    ]);
    expect(recipe?.sections.map((s) => [s.name, s.steps.map((step) => step.text)])).toEqual([
      ["Cake", ["Whisk."]],
      ["Frosting", ["Beat."]],
    ]);
    const lone = findRecipe([
      {
        "@type": "Recipe",
        recipeInstructions: [
          { "@type": "HowToSection", name: "Instructions", itemListElement: ["Mix."] },
        ],
      },
    ]);
    expect(lone?.sections).toEqual([{ name: "", steps: [{ title: "", text: "Mix.", image: "" }] }]);
  });

  it("normalizes servings, times, rating and nutrition", () => {
    const recipe = (fields: Record<string, unknown>) =>
      findRecipe([{ "@type": "Recipe", recipeIngredient: ["x"], ...fields }])!;
    expect(recipe({ recipeYield: ["10", "10 servings"] }).servings).toBe("10");
    expect(recipe({ recipeYield: "Serves 6 to 10" }).servings).toBe("6 to 10");
    expect(recipe({ recipeYield: "Makes 12" }).servings).toBe("Makes 12");
    expect(recipe({ recipeYield: ["48", "4 dozen cookies"] }).servings).toBe("4 dozen cookies");
    expect(recipe({ recipeYield: 4 }).servings).toBe("4");
    const timed = recipe({ prepTime: "PT15M", cookTime: "PT1H", totalTime: "PT0S" });
    expect([timed.prepTime, timed.cookTime, timed.totalTime]).toEqual([
      "15 min",
      "1 h",
      "1 h 15 min",
    ]);
    expect(recipe({ cookTime: "PT20M" }).totalTime).toBe("");
    expect(recipe({ aggregateRating: { ratingValue: "4.64", ratingCount: "511" } }).rating).toBe(
      4.6,
    );
    expect(recipe({ aggregateRating: { ratingValue: "5", ratingCount: "0" } }).rating).toBeNull();
    const fed = recipe({
      nutrition: {
        calories: "399.2222",
        fatContent: "2 grams fat",
        sodiumContent: "0.1 milligram of sodium",
        unsaturatedFatContent: "0 g",
      },
    });
    expect(fed.calories).toBe(399);
    expect(fed.nutrition).toEqual([
      ["Calories", "399 kcal"],
      ["Fat", "2 g"],
      ["Sodium", "0.1 mg"],
    ]);
  });
});

describe("a recipe's odd corners", () => {
  const recipe = (fields: Record<string, unknown>) =>
    findRecipe([{ "@type": "Recipe", recipeIngredient: ["x"], ...fields }])!;
  const steps = (recipeInstructions: unknown) =>
    recipe({ recipeInstructions }).sections.flatMap((s) => s.steps.map((step) => step.text));

  it("reads thousands separators", () => {
    const { calories, nutrition } = recipe({
      nutrition: { calories: "1,200 kcal", sodiumContent: "1.050 mg", fatContent: "0.125 g" },
    });
    expect(calories).toBe(1200);
    expect(nutrition).toEqual([
      ["Calories", "1200 kcal"],
      ["Fat", "0.1 g"],
      ["Sodium", "1050 mg"],
    ]);
  });

  it("finds a step's text in its directions, or in the item a ListItem holds", () => {
    const direction = (text: string) => ({ "@type": "HowToDirection", text });
    expect(
      steps([{ "@type": "HowToStep", itemListElement: [direction("Mix."), direction("Rest.")] }]),
    ).toEqual(["Mix. Rest."]);
    expect(
      steps({
        "@type": "ItemList",
        itemListElement: [
          { "@type": "ListItem", position: 1, item: { "@type": "HowToStep", text: "Bake." } },
        ],
      }),
    ).toEqual(["Bake."]);
  });

  it("strips a step's number only when it is the step's place", () => {
    expect(steps(["1. Mix.", "350. degrees is hot.", "3. Bake."])).toEqual([
      "Mix.",
      "350. degrees is hot.",
      "Bake.",
    ]);
  });

  it("knows the type by its full address, and drops empty categories", () => {
    for (const type of ["http://schema.org/Recipe", "https://schema.org/Recipe"]) {
      expect(findRecipe([{ "@type": type, recipeIngredient: ["Egg"] }])).not.toBeNull();
    }
    expect(recipe({ recipeCategory: "Dinner, " }).category).toBe("Dinner");
  });
});

describe("groupIngredients", () => {
  const items = ["1 onion", "2 carrots", "Sour cream", "Chives, sliced"];
  const card = (groups: { name: string; items: string[] }[]) => ({ groups, notesHtml: "" });

  it("applies the card's groups when the card lists the same ingredients", () => {
    expect(
      groupIngredients(
        items,
        card([
          { name: "", items: ["1 onion", "2 carrots"] },
          { name: "To serve", items: ["Sour cream", "Chives, thinly sliced"] },
        ]),
      ),
    ).toEqual([
      { name: "", items: ["1 onion", "2 carrots"] },
      { name: "To serve", items: ["Sour cream", "Chives, sliced"] },
    ]);
  });

  it("keeps the flat list when the card disagrees or has one group", () => {
    const flat = [{ name: "", items }];
    expect(
      groupIngredients(
        items,
        card([
          { name: "A", items: ["1 onion"] },
          { name: "B", items: ["Sour cream", "x"] },
        ]),
      ),
    ).toEqual(flat);
    expect(
      groupIngredients(
        items,
        card([
          { name: "A", items: ["salt", "pepper"] },
          { name: "B", items: ["oil", "flour"] },
        ]),
      ),
    ).toEqual(flat);
    expect(groupIngredients(items, card([{ name: "Ingredients for dip", items }]))).toEqual(flat);
    expect(groupIngredients(items, undefined)).toEqual(flat);
  });
});

describe("real pages", () => {
  it("Serious Eats: the card's garnish group, hours, and the space a stripped link left", async () => {
    const { recipe, markdown } = await clip("seriouseats");
    expect(recipe.ingredients.map((g) => [g.name, g.items.length])).toEqual([
      ["For Chili", 29],
      ["For Garnish (all suggestions optional)", 8],
    ]);
    expect(recipe.ingredients[0]?.items).toContain(
      "1 quart (900ml) low-sodium chicken broth (preferably homemade), divided",
    );
    expect([recipe.prepTime, recipe.cookTime, recipe.totalTime]).toEqual([
      "25 min",
      "4 h",
      "12 h 25 min",
    ]);
    expect([recipe.servings, recipe.category, recipe.calories, recipe.rating]).toEqual([
      "10",
      "Chili, Mains",
      684,
      4.3,
    ]);
    expect(markdown).toContain(
      "### For Garnish (all suggestions optional)\n\n- [ ] Scallions, sliced finely\n",
    );
    expect(markdown).toContain("8. Serve immediately");
  });

  it("Allrecipes: fractions, step photos but not the cover again, and the video", async () => {
    const { recipe, markdown } = await clip("allrecipes");
    expect(recipe.ingredients[0]?.items).toContain("½ teaspoon salt");
    expect(recipe.servings).toBe("4 dozen cookies");
    const photos = recipe.sections.flatMap((s) => s.steps).map((s) => s.image);
    expect(photos.filter(Boolean)).toHaveLength(8);
    expect(photos.at(-1)).toBe("");
    expect(recipe.video).toBe("https://content.jwplatform.com/videos/qHQSNVCK-K3AjnAEN.mp4");
    expect(markdown).toContain(
      "[Watch the video](https://content.jwplatform.com/videos/qHQSNVCK-K3AjnAEN.mp4)",
    );
    expect(markdown).toContain("## Nutrition per serving\n\n- Calories: 146 kcal\n- Fat: 8 g\n");
    expect(markdown).not.toContain("Unsaturated fat");
  });

  it("BBC Good Food: the og:image when it is bigger than the JSON-LD's", async () => {
    const { recipe } = await clip("bbcgoodfood");
    expect(recipe.image).toContain("resize=500,454");
    expect(recipe.servings).toBe("Makes 12");
    expect(recipe.nutrition[0]).toEqual(["Calories", "61 kcal"]);
  });

  it("Pinch of Yum and RecipeTin: the full-size image from a list of sizes", async () => {
    expect((await clip("pinchofyum")).recipe.image).toBe(
      "https://pinchofyum.com/tachyon/Chocolate-Chip-Cookies-Recipe.jpg",
    );
    expect((await clip("recipetin")).recipe.image).toBe(
      "https://www.recipetineats.com/tachyon/2025/10/Chicken-Chasseur-JB_7.jpg",
    );
    expect((await clip("nyt")).recipe.image).toContain("mediumSquareAt3X");
  });

  it("Pinch of Yum: decodes entities in steps; one card group keeps the list flat", async () => {
    const { recipe } = await clip("pinchofyum");
    expect(recipe.ingredients).toHaveLength(1);
    expect(recipe.sections[0]?.steps[0]?.text).toContain("It shouldn’t be hot – but");
  });

  it("RecipeTin Eats: WP Recipe Maker groups with an unnamed first group, and tidied notes", async () => {
    const { recipe } = await clip("recipetin");
    expect(recipe.ingredients.map((g) => [g.name, g.items.length])).toEqual([
      ["", 7],
      ["Sauce Chasseur", 11],
      ["For serving", 1],
    ]);
    expect(recipe.ingredients[0]?.items[0]).toBe(
      "4 chicken thighs, bone-in, skin on (~250g/8oz each) (Note 1)",
    );
    expect(recipe.sections.map((s) => s.name)).toEqual([
      "Abbreviated Recipe",
      "Chicken",
      "Chasseur Sauce",
      "Cooking",
    ]);
  });

  it("Chefkoch: a table card, @graph references, German units left decimal", async () => {
    const { recipe, markdown } = await clip("chefkoch");
    expect(recipe.author).toBe("hexe107810");
    expect(recipe.image).toContain("crop-960x540/lasagne.jpg");
    expect(recipe.ingredients.map((g) => g.name)).toEqual([
      "Für die Bolognese",
      "Für die Béchamelsauce",
      "Außerdem",
    ]);
    expect(recipe.ingredients[1]?.items).toContain("0.5 Liter Milch");
    expect([recipe.servings, recipe.totalTime, recipe.rating]).toEqual(["4", "1 h 40 min", 4.7]);
    expect(recipe.sections).toHaveLength(1);
    expect(markdown).not.toContain("Zubereitung");
  });
});

describe("recipeMarkdown", () => {
  it("writes ingredients as a checklist and steps as numbered lists", () => {
    expect(recipeMarkdown(findRecipe([dal])!)).toBe(
      [
        "![](https://example.com/dal.jpg)",
        "Lentils, slowly & simply.",
        "## Ingredients",
        "- [ ] 200 g red lentils\n- [ ] 1 onion\n- [ ] \\- 2 cloves garlic",
        "## Steps",
        "1. Rinse the lentils.",
        "### Tadka",
        "1. Fry the spices.\n2. Pour over.",
      ].join("\n\n") + "\n",
    );
  });

  it("escapes Markdown in ingredients only where it would become syntax", () => {
    const text = [
      "1. Mix",
      "salt *or* sugar",
      "sugar_free_syrup",
      "[optional] chives",
      "#1 can tomatoes",
      "$5 of cheese",
      "2 * 3 cups",
    ];
    const markdown = recipeMarkdown(findRecipe([{ "@type": "Recipe", recipeIngredient: text }])!);
    const items: string[] = [];
    parse(markdown).doc.descendants((node) => {
      if (node.type.name === "taskItem") items.push(node.textContent);
      return true;
    });
    expect(items).toEqual(text);
    expect(markdown).toContain("- [ ] sugar_free_syrup\n");
    expect(markdown).toContain("- [ ] 2 * 3 cups\n");
  });

  it("puts groups, step titles and photos, notes and nutrition in a recipe card's order", () => {
    const recipe = findRecipe(
      [
        {
          "@type": "Recipe",
          image: "https://e.com/cover.jpg",
          video: {
            "@type": "VideoObject",
            embedUrl: "https://www.youtube.com/embed/qV0F5FiXUXw?feature=oembed",
          },
          recipeIngredient: ["1 onion", "Sour cream"],
          recipeInstructions: [
            {
              "@type": "HowToStep",
              name: "Brown",
              text: "Fry the onion.",
              image: "https://e.com/step.jpg",
            },
          ],
          nutrition: { calories: "120 kcal", proteinContent: "3 g" },
        },
      ],
      {
        card: {
          groups: [
            { name: "Base", items: ["1 onion"] },
            { name: "To serve", items: ["Sour cream"] },
          ],
          notesHtml: "",
        },
      },
    )!;
    expect(recipeMarkdown(recipe, "## Storage\n\nKeeps 3 days.")).toBe(
      [
        "![](https://e.com/cover.jpg)",
        "[Watch the video](https://www.youtube.com/watch?v=qV0F5FiXUXw)",
        "## Ingredients",
        "### Base",
        "- [ ] 1 onion",
        "### To serve",
        "- [ ] Sour cream",
        "## Steps",
        "1. **Brown.** Fry the onion.\n\n   ![](https://e.com/step.jpg)",
        "## Notes",
        "### Storage",
        "Keeps 3 days.",
        "## Nutrition per serving",
        "- Calories: 120 kcal\n- Protein: 3 g",
      ].join("\n\n") + "\n",
    );
  });
});

import { describe, expect, it } from "bun:test";

import { readRecipeCard } from "./recipe-card.ts";

const dir = `${import.meta.dir}/../../test/fixtures/recipes`;

function page(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

async function card(name: string) {
  const html = await Bun.file(`${dir}/${name}.card.html`).text();
  return readRecipeCard(page(html), (notes) => notes);
}

describe("readRecipeCard", () => {
  it("reads Dotdash Meredith's list headings (Serious Eats)", async () => {
    const result = await card("seriouseats");
    expect(result?.groups.map((g) => [g.name, g.items.length])).toEqual([
      ["For Chili", 29],
      ["For Garnish (all suggestions optional)", 8],
    ]);
    expect(result?.groups[0]?.items[0]).toBe("1 pound (450 g) dried dark red kidney beans");
    expect(result?.groups[1]?.items.at(-2)).toBe("Saltine crackers");
  });

  it("reads WP Recipe Maker groups and notes, without the checkbox text or the notes title (RecipeTin Eats)", async () => {
    const result = await card("recipetin");
    expect(result?.groups.map((g) => [g.name, g.items.length])).toEqual([
      ["", 7],
      ["Sauce Chasseur", 11],
      ["For serving", 1],
    ]);
    expect(result?.groups[0]?.items[0]).toStartWith("4 chicken thighs");
    expect(result?.notesHtml).toContain("Best cut for this dish");
    expect(result?.notesHtml).not.toContain("Recipe Notes");
  });

  it("reads one group from a Tasty Recipes card (Pinch of Yum)", async () => {
    const result = await card("pinchofyum");
    expect(result?.groups).toHaveLength(1);
    expect(result?.groups[0]?.items[1]).toStartWith("1/2 cup white sugar");
    expect(result?.notesHtml).toBe("");
  });

  it("reads ingredient tables with headings (Chefkoch)", async () => {
    const result = await card("chefkoch");
    expect(result?.groups.map((g) => [g.name, g.items.length])).toEqual([
      ["Für die Bolognese", 9],
      ["Für die Béchamelsauce", 6],
      ["Außerdem", 4],
    ]);
    expect(result?.groups[0]?.items[2]).toBe("1 Bund Petersilie oder TK");
  });

  it("finds groups in an unknown card by its class name, and nothing on a page without one", () => {
    const result = readRecipeCard(
      page(`<div class="recipe-ingredients"><h3>Ingredients</h3><h4>Dough</h4><ul><li>Flour</li></ul>
        <h4>Filling:</h4><ul><li>Apples</li><li>Sugar</li></ul></div>
        <div class="tasty-recipes-notes"><h3>Notes</h3><p>Use tart apples.</p></div>`),
      (html) => html,
    );
    expect(result?.groups).toEqual([
      { name: "Dough", items: ["Flour"] },
      { name: "Filling", items: ["Apples", "Sugar"] },
    ]);
    expect(result?.notesHtml.trim()).toBe("<p>Use tart apples.</p>");
    expect(
      readRecipeCard(page("<article><p>Hello</p><ul><li>a</li></ul></article>"), (h) => h),
    ).toBeUndefined();
  });
});

// What a recipe site's own card shows that its JSON-LD flattens away: the ingredient groups ("For
// the sauce", "For serving") and the recipe notes. Read from the live page, matched against the
// JSON-LD later (clip/recipe.ts), which decides whether the groups are trusted.

export type RecipeCard = {
  // In page order; "" for items before the first heading.
  groups: { name: string; items: string[] }[];
  // The card's notes as HTML ("" for none).
  notesHtml: string;
};

// The ingredient blocks of the common recipe plugins: WP Recipe Maker, Tasty Recipes, Dotdash
// Meredith (Serious Eats, Allrecipes, Simply Recipes), Mediavine Create, BBC Good Food, then any
// element named for ingredients.
const INGREDIENTS = [
  ".wprm-recipe-ingredients-container",
  ".tasty-recipes-ingredients",
  ".mm-recipes-structured-ingredients",
  ".structured-ingredients",
  ".mv-create-ingredients",
  ".recipe__ingredients",
  '[class*="ingredients" i]',
  '[id*="ingredients" i]',
];

const NOTES = [
  ".wprm-recipe-notes",
  ".tasty-recipes-notes-body",
  ".tasty-recipes-notes",
  ".mv-create-notes-content",
  ".mv-create-notes",
];

// Checkboxes, screen-reader prefixes ("▢ "), unit toggles and buttons inside a card.
const NOISE =
  "button, input, label, svg, script, style, noscript, .sr-only, .screen-reader-text, [aria-hidden='true']";

const HEADING =
  "h2, h3, h4, h5, h6, [class*='heading' i], [class*='group-name' i], [class*='subtitle' i]";

function textOf(node: Element): string {
  const copy = node.cloneNode(true) as Element;
  for (const noise of copy.querySelectorAll(NOISE)) noise.remove();
  // Cards put quantity, unit and name in elements of their own with nothing between them.
  for (const part of copy.querySelectorAll("br, p, div, li, span, td, th")) part.after(" ");
  return (copy.textContent ?? "")
    .replace(/\s+/g, " ")
    .replace(/([([])\s/g, "$1")
    .replace(/\s([,.)\]])/g, "$1")
    .trim();
}

function groupsIn(container: Element): RecipeCard["groups"] {
  const groups: RecipeCard["groups"] = [];
  let current: RecipeCard["groups"][number] | null = null;
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_ELEMENT);
  for (
    let node = walker.nextNode() as Element | null;
    node;
    node = walker.nextNode() as Element | null
  ) {
    if (node.closest(NOISE)) continue;
    // A list item, or a table row of cells (Chefkoch).
    if (
      (node.matches("li") && !node.querySelector("li")) ||
      (node.matches("tr") && !node.querySelector("th, tr"))
    ) {
      const item = textOf(node);
      if (!item) continue;
      if (!current) groups.push((current = { name: "", items: [] }));
      current.items.push(item);
    } else if (node.matches(HEADING) && !node.querySelector("li, tr, " + HEADING)) {
      const name = textOf(node).replace(/:$/, "");
      // The card's own title ("Ingredients") is not a group.
      if (!name || /^(?:ingredients|zutaten|ingrédients|ingredienti|ingredientes)$/i.test(name))
        continue;
      groups.push((current = { name, items: [] }));
    }
  }
  return groups.filter((g) => g.items.length);
}

function notesIn(doc: Document, absolutise: (html: string) => string): string {
  for (const selector of NOTES) {
    const notes = doc.querySelector(selector);
    if (!notes) continue;
    const copy = notes.cloneNode(true) as Element;
    for (const noise of copy.querySelectorAll(NOISE)) noise.remove();
    for (const heading of copy.querySelectorAll("h2, h3, h4")) {
      if (/^(?:recipe\s+)?notes?:?$/i.test(textOf(heading))) heading.remove();
    }
    if (textOf(copy)) return absolutise(copy.innerHTML);
  }
  return "";
}

export function readRecipeCard(
  doc: Document,
  absolutise: (html: string) => string,
): RecipeCard | undefined {
  let groups: RecipeCard["groups"] = [];
  for (const selector of INGREDIENTS) {
    for (const container of doc.querySelectorAll(selector)) {
      // An element inside an earlier match is a part of it, not a card of its own.
      if (container.parentElement?.closest(selector)) continue;
      groups = groupsIn(container);
      if (groups.length) break;
    }
    if (groups.length) break;
  }
  const notesHtml = notesIn(doc, absolutise);
  return groups.length || notesHtml ? { groups, notesHtml } : undefined;
}

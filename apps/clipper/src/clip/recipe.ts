// A recipe from the page's schema.org/Recipe JSON-LD, which most recipe sites publish: the
// ingredients and steps without the story around them. Pure data in, Markdown out.

export type Recipe = {
  name: string;
  description: string;
  image: string;
  ingredients: string[];
  // Steps, under the section they belong to ("" for none).
  sections: { name: string; steps: string[] }[];
  servings: string;
  totalTime: string;
  cuisine: string;
  author: string;
};

type Json = Record<string, unknown>;

function isType(value: Json, type: string): boolean {
  const t = value["@type"];
  return Array.isArray(t) ? t.includes(type) : t === type;
}

function text(value: unknown): string {
  if (typeof value === "string") return clean(value);
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return text(value[0]);
  if (value && typeof value === "object") {
    const v = value as Json;
    return text(v.name ?? v.text ?? v.url ?? v["@id"] ?? "");
  }
  return "";
}

// JSON-LD text is often HTML-escaped or carries tags.
function clean(value: string): string {
  return value
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(text).filter(Boolean);
  const one = text(value);
  return one ? [one] : [];
}

function sectionsOf(value: unknown): Recipe["sections"] {
  const items = Array.isArray(value) ? value : value ? [value] : [];
  const loose: string[] = [];
  const sections: Recipe["sections"] = [];
  for (const item of items) {
    if (item && typeof item === "object" && isType(item as Json, "HowToSection")) {
      const section = item as Json;
      sections.push({
        name: text(section.name),
        steps: sectionsOf(section.itemListElement).flatMap((s) => s.steps),
      });
    } else if (typeof item === "string") {
      // One string holding every step, one per line.
      loose.push(
        ...item
          .split(/\r?\n+/)
          .map(clean)
          .filter(Boolean),
      );
    } else {
      const step = text(item);
      if (step) loose.push(step);
    }
  }
  return loose.length ? [{ name: "", steps: loose }, ...sections] : sections;
}

// ISO 8601 durations ("PT1H15M") as "1 h 15 min".
export function formatDuration(value: string): string {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+(?:\.\d+)?S)?)?$/i.exec(value.trim());
  if (!match) return value.trim();
  const [, d, h, m] = match;
  const hours = Number(d ?? 0) * 24 + Number(h ?? 0);
  const minutes = Number(m ?? 0);
  return [hours ? `${hours} h` : "", minutes ? `${minutes} min` : ""].filter(Boolean).join(" ");
}

export function findRecipe(jsonLd: readonly unknown[]): Recipe | null {
  const found = jsonLd.find(
    (v): v is Json => !!v && typeof v === "object" && isType(v as Json, "Recipe"),
  );
  if (!found) return null;
  const ingredients = list(found.recipeIngredient ?? found.ingredients);
  const sections = sectionsOf(found.recipeInstructions);
  if (!ingredients.length && !sections.length) return null;
  const time = text(found.totalTime) || text(found.cookTime);
  return {
    name: text(found.name),
    description: text(found.description),
    image: text(found.image),
    ingredients,
    sections,
    servings: list(found.recipeYield)[0] ?? "",
    totalTime: time ? formatDuration(time) : "",
    cuisine: list(found.recipeCuisine).join(", "),
    author: text(found.author),
  };
}

export function recipeMarkdown(recipe: Recipe): string {
  const parts: string[] = [];
  if (recipe.image) parts.push(`![](${recipe.image})`);
  if (recipe.description) parts.push(recipe.description);
  if (recipe.ingredients.length) {
    parts.push("## Ingredients", recipe.ingredients.map((i) => `- [ ] ${escape(i)}`).join("\n"));
  }
  if (recipe.sections.length) {
    parts.push("## Steps");
    for (const section of recipe.sections) {
      if (section.name) parts.push(`### ${escape(section.name)}`);
      parts.push(section.steps.map((s, i) => `${i + 1}. ${escape(s)}`).join("\n"));
    }
  }
  return `${parts.join("\n\n")}\n`;
}

// Text that would start Markdown syntax of its own at the start of a list item.
function escape(value: string): string {
  return value.replace(/^(\d+)([.)]\s)/, "$1\\$2").replace(/^([#>*+-]\s)/, "\\$1");
}

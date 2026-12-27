// A recipe from the page's schema.org/Recipe JSON-LD, which most recipe sites publish: the
// ingredients and steps without the story around them. Pure data in, Markdown out.
import { parse, schema, serialize } from "@lydie/markdown";

import type { RecipeCard } from "../page/recipe-card.ts";
import {
  clean,
  cleanIngredient,
  decodeEntities,
  durationMinutes,
  formatMinutes,
  words,
} from "./recipe-text.ts";

type Node = ReturnType<typeof schema.node>;

export type IngredientGroup = { name: string; items: string[] };
export type Step = { title: string; text: string; image: string };

export type Recipe = {
  name: string;
  description: string;
  image: string;
  video: string;
  // Under the group they belong to ("" for none); one unnamed group when the site has no groups.
  ingredients: IngredientGroup[];
  // Steps, under the section they belong to ("" for none).
  sections: { name: string; steps: Step[] }[];
  servings: string;
  prepTime: string;
  cookTime: string;
  totalTime: string;
  category: string;
  cuisine: string;
  calories: number | null;
  rating: number | null;
  // Label and amount per serving, e.g. ["Protein", "48 g"].
  nutrition: [string, string][];
  author: string;
};

// What the page around the JSON-LD adds: which recipe is the page's own, a bigger cover, and the
// recipe card's ingredient groups.
export type RecipeContext = {
  url?: string;
  title?: string;
  image?: string;
  card?: RecipeCard;
};

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const SCHEMA_ORG = /^(?:https?:\/\/schema\.org\/|schema:)/;

function isType(value: Json, type: string): boolean {
  return [value["@type"]]
    .flat()
    .some((t) => typeof t === "string" && t.replace(SCHEMA_ORG, "") === type);
}

function text(value: unknown): string {
  if (typeof value === "string") return clean(value);
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return text(value[0]);
  if (isObject(value)) return text(value.name ?? value.text ?? value.url ?? "");
  return "";
}

function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(text).filter(Boolean);
  const one = text(value);
  return one ? [one] : [];
}

// ["Dinner, Soup", "Soup", "Lunch, "] → "Dinner, Soup, Lunch".
function labels(value: unknown): string {
  const all = list(value).flatMap((label) => label.split(/\s*,\s*/));
  return [...new Set(all.filter(Boolean))].join(", ");
}

// Every object in the JSON-LD, including those in @graph, mainEntity and arrays.
function objects(jsonLd: readonly unknown[]): Json[] {
  const out: Json[] = [];
  const seen = new Set<unknown>();
  const add = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(add);
    else if (isObject(value) && !seen.has(value)) {
      seen.add(value);
      out.push(value);
      add(value["@graph"]);
      add(value.mainEntity);
    }
  };
  add(jsonLd);
  return out;
}

function sameUrl(a: string, b: string): boolean {
  const norm = (url: string) =>
    url
      .replace(/[#?].*$/, "")
      .replace(/\/+$/, "")
      .replace(/^https?:\/\/(www\.)?/, "");
  return !!a && !!b && norm(a) === norm(b);
}

function sameTitle(a: string, b: string): boolean {
  const norm = (title: string) =>
    clean(title)
      .toLowerCase()
      .replace(/\s+recipe$/, "")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  return !!a && !!b && norm(a) === norm(b);
}

// A page of several recipes (a roundup) has one Recipe each: the page's own is the one at its
// URL or with its title, else the first.
function pick(recipes: Json[], context: RecipeContext): Json | undefined {
  const url = context.url ?? "";
  const title = context.title ?? "";
  const pageOf = (r: Json) => {
    const page = r.mainEntityOfPage;
    return typeof page === "string" ? page : isObject(page) ? text(page["@id"] ?? page.url) : "";
  };
  return (
    recipes.find((r) => sameUrl(text(r.url), url) || sameUrl(pageOf(r), url)) ??
    recipes.find((r) => sameTitle(text(r.name), title)) ??
    recipes[0]
  );
}

// `{ "@id": "…#/schema/person/1" }` points at an object elsewhere in the @graph.
function resolve(value: unknown, all: Json[]): unknown {
  if (Array.isArray(value)) return value.map((v) => resolve(v, all));
  const isRef = (o: Json) => Object.keys(o).every((key) => key === "@id" || key === "@type");
  if (isObject(value) && typeof value["@id"] === "string" && isRef(value)) {
    return all.find((o) => o["@id"] === value["@id"] && !isRef(o)) ?? value;
  }
  return value;
}

function names(value: unknown, all: Json[]): string {
  const items = [resolve(value, all)].flat();
  const out = items
    .map((item) => (typeof item === "string" ? clean(item) : isObject(item) ? text(item.name) : ""))
    .filter((name) => name && !/^https?:\/\//.test(name));
  return [...new Set(out)].join(", ");
}

// "/1500x0/", "?resize=440,400", "-500x375.jpg", "?w=1200": the width an image URL asks for.
function widthFromUrl(url: string): number | null {
  const size =
    /[-_/=](\d{2,5})(?:x|%2C|,)\d{1,5}(?=[./&_-]|$)/i.exec(url) ??
    /[?&](?:w|width|fit|resize)=(\d{2,5})\b/i.exec(url);
  return size ? Number(size[1]) : null;
}

type Candidate = { url: string; width: number | null };

function images(value: unknown): Candidate[] {
  if (typeof value === "string") {
    const url = clean(value);
    return url ? [{ url, width: widthFromUrl(url) }] : [];
  }
  if (Array.isArray(value)) return value.flatMap(images);
  if (!isObject(value)) return [];
  const url = text(value.url ?? value.contentUrl ?? "");
  if (!url) return [];
  const width = Number(value.width);
  return [{ url, width: width > 0 ? width : widthFromUrl(url) }];
}

// The widest of a list of sizes. A URL without a size whose sized copies are also listed is the
// original ("x.jpg" next to "x-500x500.jpg"), so it beats them.
function widest(candidates: Candidate[]): Candidate | undefined {
  const stem = (url: string) =>
    url.replace(/[?#].*$/, "").replace(/-\d{2,5}x\d{1,5}(?=\.\w+$)/, "");
  const max = Math.max(0, ...candidates.map((c) => c.width ?? 0));
  const scored = candidates.map((c) => ({
    ...c,
    score:
      c.width ??
      (candidates.some((o) => o.width !== null && stem(o.url) === stem(c.url)) ? max + 1 : 0),
  }));
  return scored.reduce<(typeof scored)[number] | undefined>(
    (best, c) => (!best || c.score > best.score ? c : best),
    undefined,
  );
}

// The recipe's own photo, unless the page's og:image is a bigger copy or the recipe has none.
function pickImage(recipeImage: unknown, pageImage: string): string {
  const best = widest(images(recipeImage));
  const page = images(pageImage)[0];
  if (!best) return page?.url ?? "";
  return page && best.width !== null && page.width !== null && page.width > best.width
    ? page.url
    : best.url;
}

function videoUrl(value: unknown): string {
  const video = [value].flat().find(isObject);
  if (!video) return "";
  const urls = [video.contentUrl, video.url, video.embedUrl].map((u) => text(u));
  const watch = urls.find((u) => /youtube\.com\/watch|youtu\.be\/|vimeo\.com\/\d/.test(u));
  if (watch) return watch;
  const embed = /youtube(?:-nocookie)?\.com\/embed\/([\w-]{6,})/.exec(urls[2] ?? "");
  if (embed) return `https://www.youtube.com/watch?v=${embed[1]}`;
  return urls.find((u) => /^https?:\/\//.test(u)) ?? "";
}

// recipeYield: "10", ["10", "10 servings"], "Serves 6 to 10" → "10", "6 to 10"; "Makes 12" and
// "4 dozen cookies" say what you get, so they stay.
function servingsOf(value: unknown): string {
  const all = list(value);
  const plain = (s: string) =>
    s
      .replace(/^(?:serves|servings?|portions?|yield:?)\s+/i, "")
      .replace(/\s+(?:servings?|portions?|people|persons?|personen|portionen)$/i, "")
      .trim();
  const descriptive = all.find((s) => plain(s) === s && !/^\d+(?:\s*(?:-|–|to)\s*\d+)?$/.test(s));
  return descriptive ?? (all[0] ? plain(all[0]) : "");
}

function minutesOf(value: unknown): number | null {
  const raw = text(value);
  return raw ? durationMinutes(raw) : null;
}

const NUTRIENTS: [string, string][] = [
  ["calories", "Calories"],
  ["fatContent", "Fat"],
  ["saturatedFatContent", "Saturated fat"],
  ["unsaturatedFatContent", "Unsaturated fat"],
  ["transFatContent", "Trans fat"],
  ["cholesterolContent", "Cholesterol"],
  ["sodiumContent", "Sodium"],
  ["carbohydrateContent", "Carbohydrates"],
  ["fiberContent", "Fiber"],
  ["sugarContent", "Sugar"],
  ["proteinContent", "Protein"],
];

const UNITS: [RegExp, string][] = [
  [/^(?:kcal|cal|calories?|kilocalories?)$/i, "kcal"],
  [/^(?:g|grams?|gr)$/i, "g"],
  [/^(?:mg|milligrams?)$/i, "mg"],
  [/^(?:µg|mcg|micrograms?)$/i, "µg"],
];

// "1,200" and "1.200", not "0.125" or "399.2222".
const THOUSANDS = /^[1-9]\d{0,2}(?:[.,]\d{3})+(?!\d)/;

// "7 grams carbohydrates" → "7 g", "399.2222" → "399 kcal"; null for nothing or zero (sites fill
// fields they don't know with "0 g").
function amount(value: string, key: string): { number: number; text: string } | null {
  const plain = value.trim().replace(THOUSANDS, (digits) => digits.replace(/[.,]/g, ""));
  const match = /^(\d+(?:[.,]\d+)?)\s*([a-zµ]*)/i.exec(plain);
  if (!match) return null;
  const number = Number(match[1]!.replace(",", "."));
  if (!(number > 0)) return null;
  const unit =
    UNITS.find(([pattern]) => pattern.test(match[2]!))?.[1] ??
    (key === "calories" ? "kcal" : match[2]!);
  const rounded =
    number >= 10 || key === "calories" ? Math.round(number) : Math.round(number * 10) / 10;
  return { number: rounded, text: unit ? `${rounded} ${unit}` : String(rounded) };
}

function nutritionOf(value: unknown): { calories: number | null; rows: [string, string][] } {
  if (!isObject(value)) return { calories: null, rows: [] };
  const rows: [string, string][] = [];
  let calories: number | null = null;
  for (const [key, label] of NUTRIENTS) {
    const parsed = amount(text(value[key]), key);
    if (!parsed) continue;
    if (key === "calories") calories = parsed.number;
    rows.push([label, parsed.text]);
  }
  return { calories, rows };
}

function ratingOf(value: unknown): number | null {
  if (!isObject(value)) return null;
  const rating = Number(text(value.ratingValue));
  const count = Number(text(value.ratingCount ?? value.reviewCount ?? "1"));
  if (!(rating > 0) || count === 0) return null;
  return Math.round(rating * 10) / 10;
}

// "Step 1:", "1.", "2)" in front of a step's text: the list numbers it already. A bare number is
// the site's only when it is the step's place, in its section or in the recipe; "350. degrees" isn't.
function stripNumber(step: string, places: number[]): string {
  const text = step.replace(/^(?:step|schritt|étape|paso|passo)\s*\d+\s*[.:)–-]?\s+/i, "");
  const number = /^(\d+)\s*[.:)]\s+/.exec(text);
  return number && places.includes(Number(number[1])) ? text.slice(number[0].length) : text;
}

function stripNumbers(sections: Section[]): void {
  let place = 0;
  for (const section of sections) {
    section.steps.forEach((step, i) => {
      step.text = stripNumber(step.text, [i + 1, ++place]);
    });
  }
}

// A step's own parts (HowToDirection, HowToTip) as one text.
function partsText(value: unknown): string {
  return [value]
    .flat()
    .map((part) => (isObject(part) ? text(part.text) || text(part.item) : text(part)))
    .filter(Boolean)
    .join(" ");
}

function stepOf(item: unknown): Step | null {
  if (typeof item === "string") {
    const body = clean(item);
    return body ? { title: "", text: body, image: "" } : null;
  }
  if (!isObject(item)) return null;
  const name = text(item.name);
  const body = text(item.text ?? item.description ?? "") || partsText(item.itemListElement) || name;
  if (!body) return null;
  // Plugins fill a step's name with its text, or the start of it cut short: that is no title.
  const cut = /(?:…|\.\.\.)$/.test(name);
  const short = name.replace(/(?:…|\.\.\.)$/, "").trim();
  const copy = short === body || (body.startsWith(short) && (cut || short.length > 50));
  const isTitle = !!short && !copy && short.length <= 80;
  return {
    title: isTitle ? short.replace(/:$/, "") : "",
    text: body,
    image: widest(images(item.image))?.url ?? "",
  };
}

// recipeInstructions as one string: "<ol><li>…</li></ol>", "<p>…</p><p>…</p>" (sometimes
// escaped), or one step per line.
function splitSteps(value: string): string[] {
  const html = /<(?:li|p|br)\b/i.test(value)
    ? value
    : /&lt;(?:li|p|br)\b/i.test(value)
      ? decodeEntities(value)
      : "";
  const parts = !html
    ? value.split(/\r?\n+/)
    : /<li\b/i.test(html)
      ? [...html.matchAll(/<li\b[^>]*>([\s\S]*?)(?=<li\b|<\/[ou]l>|$)/gi)].map((m) => m[1]!)
      : html.split(/<br\s*\/?>|<\/?p\b[^>]*>/i);
  return parts.map(clean).filter(Boolean);
}

type Section = { name: string; steps: Step[] };

function sectionsOf(value: unknown): Section[] {
  const items = [value].flat().filter((item) => item !== undefined && item !== null);
  const sections: Section[] = [];
  let loose: Step[] = [];
  const flush = () => {
    if (loose.length) sections.push({ name: "", steps: loose });
    loose = [];
  };
  for (const entry of items) {
    // A ListItem holds the step or section it stands for.
    const item = isObject(entry) && isObject(entry.item) ? entry.item : entry;
    if (isObject(item) && isType(item, "HowToSection")) {
      flush();
      const name = text(item.name);
      // A section inside a section heads its own part; the outer name goes on the first.
      sectionsOf(item.itemListElement ?? item.steps).forEach((part, i) => {
        sections.push({ name: part.name || (i === 0 ? name : ""), steps: part.steps });
      });
    } else if (isObject(item) && isType(item, "ItemList")) {
      loose.push(...sectionsOf(item.itemListElement).flatMap((s) => s.steps));
    } else if (typeof item === "string") {
      loose.push(...splitSteps(item).flatMap((part) => stepOf(part) ?? []));
    } else {
      const step = stepOf(item);
      if (step) loose.push(step);
    }
  }
  flush();
  return sections;
}

// A step photo is kept when it belongs to that step alone: not the cover, not on several steps.
function keepStepImages(sections: Section[], cover: string): void {
  const counts = new Map<string, number>();
  for (const step of sections.flatMap((s) => s.steps)) {
    if (step.image) counts.set(step.image, (counts.get(step.image) ?? 0) + 1);
  }
  for (const step of sections.flatMap((s) => s.steps)) {
    if (step.image && (step.image === cover || counts.get(step.image)! > 1)) step.image = "";
  }
}

function similar(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return x.size === y.size;
  let shared = 0;
  for (const word of x) if (y.has(word)) shared++;
  return shared / Math.min(x.size, y.size) >= 0.5;
}

// The card's groups applied to the JSON-LD's flat list, when the card lists the same ingredients
// in the same order. Sites rewrite their cards without updating the JSON-LD ("Saltines" in one,
// "Saltine crackers" in the other), so most items matching is enough; a different count is not.
export function groupIngredients(items: string[], card: RecipeCard | undefined): IngredientGroup[] {
  const flat = [{ name: "", items }];
  const groups = card?.groups.filter((g) => g.items.length) ?? [];
  if (groups.length < 2) return flat;
  const cardItems = groups.flatMap((g) => g.items);
  if (cardItems.length !== items.length) return flat;
  const matching = cardItems.filter((item, i) => similar(item, items[i]!)).length;
  if (matching < Math.ceil(items.length * 0.75)) return flat;
  let start = 0;
  return groups.map((group) => {
    const out = { name: group.name, items: items.slice(start, start + group.items.length) };
    start += group.items.length;
    return out;
  });
}

export function findRecipe(jsonLd: readonly unknown[], context: RecipeContext = {}): Recipe | null {
  const all = objects(jsonLd);
  const candidates = all.filter(
    (o) => isType(o, "Recipe") && (o.recipeIngredient || o.ingredients || o.recipeInstructions),
  );
  const found = pick(candidates, context);
  if (!found) return null;
  const ingredients = [found.recipeIngredient ?? found.ingredients]
    .flat()
    .map((i) => (typeof i === "string" ? cleanIngredient(i) : cleanIngredient(text(i))))
    .filter(Boolean);
  const sections = sectionsOf(found.recipeInstructions);
  stripNumbers(sections);
  // One section's name ("Instructions", "Zubereitung") only repeats "Steps".
  if (sections.length === 1) sections[0]!.name = "";
  if (!ingredients.length && !sections.length) return null;
  const image = pickImage(resolve(found.image, all), context.image ?? "");
  keepStepImages(sections, image);
  const prep = minutesOf(found.prepTime);
  const cook = minutesOf(found.cookTime);
  const total = minutesOf(found.totalTime) || (prep && cook ? prep + cook : null);
  const nutrition = nutritionOf(found.nutrition);
  const name = text(found.name) || text(found.headline);
  return {
    name,
    description: text(found.description),
    image,
    video: videoUrl(found.video),
    ingredients: ingredients.length ? groupIngredients(ingredients, context.card) : [],
    sections,
    servings: servingsOf(found.recipeYield),
    prepTime: prep ? formatMinutes(prep) : "",
    cookTime: cook ? formatMinutes(cook) : "",
    totalTime: total ? formatMinutes(total) : "",
    category: labels(found.recipeCategory),
    cuisine: labels(found.recipeCuisine),
    calories: nutrition.calories,
    rating: ratingOf(found.aggregateRating),
    nutrition: nutrition.rows,
    author: names(found.author, all),
  };
}

function paragraph(...content: Node[]): Node {
  return schema.node("paragraph", null, content);
}

function heading(level: number, value: string): Node {
  return schema.node("heading", { level }, [schema.text(value)]);
}

function image(src: string): Node {
  return paragraph(schema.node("image", { src, alt: "", title: null }));
}

function link(label: string, href: string): Node {
  return paragraph(schema.text(label, [schema.mark("link", { href, title: null })]));
}

function checklist(items: string[]): Node {
  return schema.node(
    "taskList",
    null,
    items.map((item) =>
      schema.node("taskItem", { checked: false }, [paragraph(schema.text(item))]),
    ),
  );
}

function stepItem(step: Step): Node {
  const content = step.title
    ? [
        schema.text(/[.!?]$/.test(step.title) ? step.title : `${step.title}.`, [
          schema.mark("bold"),
        ]),
        schema.text(` ${step.text}`),
      ]
    : [schema.text(step.text)];
  return schema.node("listItem", null, [
    paragraph(...content),
    ...(step.image ? [image(step.image)] : []),
  ]);
}

// The notes' own headings sit below "## Notes".
function notesBlocks(markdown: string): Node[] {
  const blocks: Node[] = [];
  parse(markdown).doc.forEach((block) => {
    blocks.push(
      block.type.name === "heading" && block.attrs.level < 3
        ? schema.node("heading", { ...block.attrs, level: 3 }, block.content)
        : block,
    );
  });
  return blocks;
}

// Built as a document and written by @lydie/markdown, so a "*", "_" or "1." in an ingredient is
// escaped exactly where it would otherwise become syntax.
export function recipeMarkdown(recipe: Recipe, notes = ""): string {
  const blocks: Node[] = [];
  if (recipe.image) blocks.push(image(recipe.image));
  if (recipe.description) blocks.push(paragraph(schema.text(recipe.description)));
  if (recipe.video) blocks.push(link("Watch the video", recipe.video));
  if (recipe.ingredients.length) {
    blocks.push(heading(2, "Ingredients"));
    for (const group of recipe.ingredients) {
      if (group.name) blocks.push(heading(3, group.name));
      blocks.push(checklist(group.items));
    }
  }
  if (recipe.sections.length) {
    blocks.push(heading(2, "Steps"));
    for (const section of recipe.sections) {
      if (section.name) blocks.push(heading(3, section.name));
      blocks.push(schema.node("orderedList", { start: 1 }, section.steps.map(stepItem)));
    }
  }
  const noteBlocks = notes.trim() ? notesBlocks(notes) : [];
  if (noteBlocks.length) blocks.push(heading(2, "Notes"), ...noteBlocks);
  if (recipe.nutrition.length) {
    blocks.push(
      heading(2, "Nutrition per serving"),
      schema.node(
        "bulletList",
        null,
        recipe.nutrition.map(([label, value]) =>
          schema.node("listItem", null, [paragraph(schema.text(`${label}: ${value}`))]),
        ),
      ),
    );
  }
  if (!blocks.length) return "";
  return serialize(schema.node("doc", null, blocks));
}

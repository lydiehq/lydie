import { z } from "zod";

import { Uuid } from "./entities.ts";

// What a titled capture is: the web clipper's kinds of page. The inbox's Type property offers
// these options; a capture without a type leaves it empty.
export const CAPTURE_TYPES = [
  "article",
  "selection",
  "bookmark",
  "recipe",
  "video",
  "post",
] as const;
export const CaptureType = z.enum(CAPTURE_TYPES).meta({ id: "CaptureType" });
export type CaptureType = z.infer<typeof CaptureType>;

export type CaptureField = {
  // The frontmatter key the web clipper sends it under.
  key: string;
  // The property a collection gets for it when it makes room.
  type: "text" | "url" | "number" | "date" | "select";
};

const PAGE_FIELDS: readonly CaptureField[] = [
  { key: "Link", type: "url" },
  { key: "Site", type: "text" },
  { key: "Author", type: "text" },
  { key: "Published", type: "date" },
];

// What a clip of each type can carry besides its title and text.
export const CAPTURE_FIELDS: Record<CaptureType, readonly CaptureField[]> = {
  article: PAGE_FIELDS,
  selection: PAGE_FIELDS,
  bookmark: PAGE_FIELDS,
  recipe: [
    ...PAGE_FIELDS,
    { key: "Servings", type: "text" },
    { key: "Prep time", type: "text" },
    { key: "Cook time", type: "text" },
    { key: "Total time", type: "text" },
    { key: "Category", type: "text" },
    { key: "Cuisine", type: "select" },
    { key: "Calories", type: "number" },
    { key: "Rating", type: "number" },
  ],
  video: [...PAGE_FIELDS, { key: "Duration", type: "text" }],
  post: PAGE_FIELDS,
};

// A collection taking one type of clip (`DatabaseConfig.clips`). `fields` says where a field goes
// when its name is not the property's: a property's id, or null to leave the field out. A field
// that is not listed goes to the property of its name (key or name, any case); one with no
// property, or a value the property cannot hold, stays on the page under its own name.
export const ClipRule = z
  .object({
    type: CaptureType,
    fields: z.record(z.string().min(1).max(100), Uuid.nullable()).optional(),
  })
  .meta({ id: "ClipRule" });
export type ClipRule = z.infer<typeof ClipRule>;

export const ClipRules = z
  .array(ClipRule)
  .max(CAPTURE_TYPES.length)
  .refine(
    (rules) => new Set(rules.map((r) => r.type)).size === rules.length,
    "A type of clip is listed once",
  );

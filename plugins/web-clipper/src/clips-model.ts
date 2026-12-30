import { CAPTURE_FIELDS, clipProperty, isStoredType } from "@lydie/plugin-api/databases";
import type {
  CaptureField,
  CaptureType,
  ClipRule,
  DatabaseProperty,
  DatabaseSummaryRow,
} from "@lydie/plugin-api/databases";

// In the order the settings list them.
export const CLIP_KINDS: Record<CaptureType, { label: string; about: string }> = {
  recipe: { label: "Recipes", about: "Ingredients, steps, times and servings" },
  article: { label: "Articles", about: "The text, with its author and date" },
  video: { label: "Videos", about: "Chapters and the transcript" },
  post: { label: "Posts", about: "The post and its pictures" },
  bookmark: { label: "Bookmarks", about: "The title, link and description" },
  selection: { label: "Selections", about: "The text you selected" },
};

export type ClipCollection = Pick<
  DatabaseSummaryRow,
  "id" | "title" | "parentId" | "createdAt" | "config"
>;

const rulesOf = (collection: ClipCollection) => collection.config.clips ?? [];

export function ruleFor(rules: readonly ClipRule[], type: CaptureType): ClipRule | undefined {
  return rules.find((rule) => rule.type === type);
}

// The inbox is a collection once a clip has landed in it; `inbox.capture` finds it by this name.
export function isInbox(collection: Pick<ClipCollection, "title" | "parentId">): boolean {
  return collection.parentId === null && collection.title.trim().toLowerCase() === "inbox";
}

// The collection clips of a type land in, null for the inbox. The oldest that takes the type gets
// them, as in `inbox.capture`.
export function destinationOf(
  collections: readonly ClipCollection[],
  type: CaptureType,
): ClipCollection | null {
  const [oldest] = collections
    .filter((collection) => ruleFor(rulesOf(collection), type))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return oldest && !isInbox(oldest) ? oldest : null;
}

export type ClipsUpdate = { id: string; clips: ClipRule[] };

// The collections whose clips change when a type is sent to `targetId` (null: the inbox).
export function withDestination(
  collections: readonly ClipCollection[],
  type: CaptureType,
  targetId: string | null,
): ClipsUpdate[] {
  return collections.flatMap((collection) => {
    const rules = rulesOf(collection);
    const takes = ruleFor(rules, type) !== undefined;
    if (takes === (collection.id === targetId)) return [];
    const clips = takes ? rules.filter((rule) => rule.type !== type) : [...rules, { type }];
    return [{ id: collection.id, clips }];
  });
}

// A property's id, null to leave the field out, undefined to match by name: as `ClipRule.fields`.
export type FieldChoice = string | null | undefined;

function withFields(rule: ClipRule, entries: readonly [string, string | null][]): ClipRule {
  return {
    type: rule.type,
    ...(entries.length > 0 ? { fields: Object.fromEntries(entries) } : {}),
  };
}

export function withField(
  rules: readonly ClipRule[],
  type: CaptureType,
  key: string,
  choice: FieldChoice,
): ClipRule[] {
  return rules.map((rule) => {
    if (rule.type !== type) return rule;
    const entries = Object.entries(rule.fields ?? {}).filter(([field]) => field !== key);
    if (choice !== undefined) entries.push([key, choice]);
    return withFields(rule, entries);
  });
}

// The properties `clipProperty` can answer with.
export function fieldTargets(properties: readonly DatabaseProperty[]): DatabaseProperty[] {
  return properties.filter((p) => isStoredType(p.type) && p.type !== "uniqueId" && !p.deletedAt);
}

// `database.update` refuses the whole list when a field names a property that was deleted or can
// no longer hold a value, so those fields match by name again before anything is written.
export function withoutStaleFields(
  rules: readonly ClipRule[],
  properties: readonly DatabaseProperty[],
): ClipRule[] {
  const ids = new Set(fieldTargets(properties).map((p) => p.id));
  return rules.map((rule) =>
    withFields(
      rule,
      Object.entries(rule.fields ?? {}).filter(([, id]) => id === null || ids.has(id)),
    ),
  );
}

export function missingFields(
  rule: ClipRule,
  properties: readonly DatabaseProperty[],
): CaptureField[] {
  return CAPTURE_FIELDS[rule.type].filter(
    ({ key }) => clipProperty(key, rule, properties) === undefined,
  );
}

export function fieldSummary(rule: ClipRule, properties: readonly DatabaseProperty[]): string {
  const fields = CAPTURE_FIELDS[rule.type];
  const filled = fields.filter(({ key }) => clipProperty(key, rule, properties)).length;
  return filled === fields.length
    ? `All ${filled} fields fill a property`
    : `${filled} of ${fields.length} fields fill a property`;
}

export const BY_NAME = "byName";
export const LEAVE_OUT = "leaveOut";

// What a field's chip says, and which item of its menu is checked. `property` is null for a field
// that fills none.
export function fieldChip(
  rule: ClipRule,
  key: string,
  properties: readonly DatabaseProperty[],
): { label: string; property: DatabaseProperty | null; selected: string } {
  const property = clipProperty(key, rule, properties);
  if (property === null) return { label: "Left out", property, selected: LEAVE_OUT };
  if (property === undefined) return { label: "On the page", property: null, selected: BY_NAME };
  const chosen = rule.fields?.[key] === property.id;
  return { label: property.name, property, selected: chosen ? property.id : BY_NAME };
}

export function choiceOf(selected: string): FieldChoice {
  if (selected === BY_NAME) return undefined;
  return selected === LEAVE_OUT ? null : selected;
}

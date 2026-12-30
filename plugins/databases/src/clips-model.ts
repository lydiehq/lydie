import { CAPTURE_FIELDS, clipProperty, isStoredType } from "@lydie/plugin-api/databases";
import type {
  CaptureField,
  CaptureType,
  ClipRule,
  Database,
  DatabaseProperty,
} from "@lydie/plugin-api/databases";

export const CLIP_LABELS: Record<CaptureType, string> = {
  article: "Articles",
  selection: "Selections",
  bookmark: "Bookmarks",
  recipe: "Recipes",
  video: "Videos",
  post: "Posts",
};

export function ruleFor(rules: readonly ClipRule[], type: CaptureType): ClipRule | undefined {
  return rules.find((rule) => rule.type === type);
}

export function withType(rules: readonly ClipRule[], type: CaptureType, on: boolean): ClipRule[] {
  if (!on) return rules.filter((rule) => rule.type !== type);
  return ruleFor(rules, type) ? [...rules] : [...rules, { type }];
}

// A property's id, null to leave the field out, undefined for automatic: as `ClipRule.fields`.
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
// no longer hold a value, so those fields go back to automatic before anything is written.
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

export type ClipCollection = Pick<Database, "id" | "createdAt" | "config"> & { title: string };

// The other collection each type of clip lands in. The oldest that takes a type gets it, as in
// `inbox.capture`, so a type this collection takes is listed too when an older one has it.
export function takenElsewhere(
  collections: readonly ClipCollection[],
  thisId: string,
): Map<CaptureType, ClipCollection> {
  const oldestFirst = [...collections].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  const takers = new Map<CaptureType, ClipCollection>();
  for (const collection of oldestFirst) {
    for (const { type } of collection.config.clips ?? []) {
      if (!takers.has(type)) takers.set(type, collection);
    }
  }
  return new Map([...takers].filter(([, collection]) => collection.id !== thisId));
}

export function missingFields(
  rule: ClipRule,
  properties: readonly DatabaseProperty[],
): CaptureField[] {
  return CAPTURE_FIELDS[rule.type].filter(
    ({ key }) =>
      rule.fields?.[key] === undefined && clipProperty(key, rule, properties) === undefined,
  );
}

export const AUTOMATIC = "automatic";
export const LEAVE_OUT = "leaveOut";

// What a field's select shows: `selected` is null when the property chosen for it is gone.
export function fieldSelect(
  rule: ClipRule,
  key: string,
  properties: readonly DatabaseProperty[],
): { selected: string | null; automatic: string } {
  const chosen = rule.fields?.[key];
  const automatic = clipProperty(key, { type: rule.type }, properties);
  return {
    selected:
      chosen === undefined
        ? AUTOMATIC
        : chosen === null
          ? LEAVE_OUT
          : (clipProperty(key, rule, properties)?.id ?? null),
    automatic: `Automatic · ${automatic?.name ?? "kept on the page"}`,
  };
}

export function choiceOf(selected: string): FieldChoice {
  if (selected === AUTOMATIC) return undefined;
  return selected === LEAVE_OUT ? null : selected;
}

// Files of a plan the workspace will not take, left out before anything is written: shortcuts,
// programs and scripts in every workspace, OS junk silently, and in a cloud workspace any type its
// core refuses. One warning names them, and embeds of a skipped file keep its name (a missing
// file, as Obsidian shows one) instead of a placeholder.
import { attachmentRefusal, describeSkippedFiles } from "@lydie/contract";
import type { PropertyValue } from "@lydie/contract";

import { IMPORT_FILE_PREFIX, importFileRef } from "./plan.ts";
import type { ImportPlan } from "./plan.ts";

export type SkipOptions = { hosted: boolean };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Returns the plan unchanged when nothing is skipped, so calling it twice adds no second warning.
export function skipUnattachable(plan: ImportPlan, options: SkipOptions): ImportPlan {
  const skipped = new Map<string, string>();
  const named: string[] = [];
  for (const file of plan.files) {
    const refusal = attachmentRefusal(file, { hosted: options.hosted, importing: true });
    if (!refusal) continue;
    skipped.set(file.id, file.name);
    if (refusal !== "system") named.push(file.name);
  }
  if (!skipped.size) return plan;

  const pattern = new RegExp(
    `\\[\\[${escape(IMPORT_FILE_PREFIX)}(${[...skipped.keys()].map(escape).join("|")})`,
    "g",
  );
  const refs = new Set([...skipped.keys()].map(importFileRef));
  const keep = (value: PropertyValue): PropertyValue | undefined => {
    if (typeof value === "string") return refs.has(value) ? undefined : value;
    if (Array.isArray(value)) return value.filter((v) => !refs.has(v));
    return value;
  };
  const clean = (values: Record<string, PropertyValue> | undefined) => {
    if (!values) return values;
    const out: Record<string, PropertyValue> = {};
    for (const [key, value] of Object.entries(values)) {
      const kept = keep(value);
      if (kept !== undefined) out[key] = kept;
    }
    return out;
  };

  const message = describeSkippedFiles(named);
  return {
    ...plan,
    pages: plan.pages.map((page) => ({
      ...page,
      markdown: page.markdown.replace(pattern, (_, id: string) => `[[${skipped.get(id)!}`),
      properties: clean(page.properties),
      values: clean(page.values),
    })),
    files: plan.files.filter((file) => !skipped.has(file.id)),
    warnings: message ? [{ message }, ...plan.warnings] : plan.warnings,
  };
}

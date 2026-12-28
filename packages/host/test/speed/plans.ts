// How SQLite answers each statement: what it reads from end to end, and what it sorts for itself.
import type { Store } from "@lydie/store";

import { planOf } from "../../../store/test/native.ts";
import type { Seen } from "./walk.ts";

export type Plan = { name: string; sql: string; scans: string[]; sorts: string[] };

// Of a list in a parameter, of rows another part of the statement has made, or of nothing at all.
const HARMLESS =
  /^SCAN (CONSTANT ROW|\d+-ROW|json_each|value|subquery|\(|[a-z_]+ (EXISTS )?VIRTUAL TABLE)/i;

const oneLine = (sql: string) => sql.replace(/\s+/g, " ").trim();

export async function plansOf(
  store: Store,
  seen: Seen,
  names: ReadonlyMap<string, string>,
): Promise<Plan[]> {
  const plans = new Map<string, Plan>();
  // A write goes through PowerSync's view of the table: one row of it, that the triggers get.
  const views = new Set(store.db.schema.tables.map((table) => table.name));
  for (const statement of seen.values()) {
    if (!/^\s*(SELECT|WITH|UPDATE|DELETE|INSERT)/i.test(statement.sql)) continue;
    if (/powersync_|sqlite_master|ps_/.test(statement.sql)) continue;
    const steps = (await planOf(store, statement)).map(({ detail }) => detail);
    // A table of the statement's own (WITH) is as long as what filled it.
    const own = new Set(
      [...statement.sql.matchAll(/(?:WITH(?: RECURSIVE)?|,)\s*([a-z_]+)\s*(?:\([^)]*\))?\s*AS/gi)]
        .map((match) => match[1]!)
        .concat(steps.flatMap((step) => /^(?:MATERIALIZE|CO-ROUTINE) (\w+)/.exec(step)?.[1] ?? [])),
    );
    for (const name of [...own])
      for (const match of statement.sql.matchAll(
        new RegExp(`(?:FROM|JOIN)\\s+${name}\\s+(?:AS\\s+)?(\\w+)`, "gi"),
      ))
        own.add(match[1]!);
    const scans = steps.filter(
      (step) =>
        step.startsWith("SCAN ") &&
        !HARMLESS.test(step) &&
        !own.has(/^SCAN (\w+)/.exec(step)![1]!) &&
        !views.has(/^SCAN (\w+)/.exec(step)![1]!),
    );
    const sorts = steps.filter((step) => step.includes("TEMP B-TREE"));
    const name = names.get(statement.sql) ?? oneLine(statement.sql).slice(0, 110);
    const key = [name, ...scans, ...sorts].join();
    if (scans.length > 0 || sorts.length > 0)
      plans.set(key, { name, sql: oneLine(statement.sql), scans, sorts: [...new Set(sorts)] });
  }
  return [...plans.values()];
}

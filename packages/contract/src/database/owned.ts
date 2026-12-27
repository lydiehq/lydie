import { z } from "zod";

import { Title } from "../entities.ts";
import { hash128 } from "../getting-started.ts";
import { hashSpelling, uuidFromBits } from "../ids.ts";
import {
  DatabaseOwner,
  PropertyConfigInput,
  PropertyKeyName,
  PropertyType,
  ViewType,
} from "./entities.ts";

// What an owned database starts with (LYD-712). A plan is data in the contract, not in the plugin,
// because the database is also made where no plugin runs: by the core for a capture, by the
// desktop app without a window.
export const OwnedPlan = z
  .object({
    title: Title,
    viewType: ViewType.default("list"),
    properties: z
      .array(
        z.object({
          role: z.string().regex(/^[a-z][A-Za-z0-9]{0,63}$/),
          name: z.string().trim().min(1).max(200),
          type: PropertyType.exclude(["title"]),
          key: PropertyKeyName.optional(),
          config: PropertyConfigInput.optional(),
        }),
      )
      .max(40)
      .refine(
        (ps) => new Set(ps.map((p) => p.role)).size === ps.length,
        "Two properties have the same role",
      )
      .default([]),
  })
  .meta({ id: "OwnedPlan" });
export type OwnedPlan = z.infer<typeof OwnedPlan>;
export type OwnedPlanInput = z.input<typeof OwnedPlan>;

export const OwnerKey = DatabaseOwner.pick({ plugin: true, key: true });
export type OwnerKey = z.infer<typeof OwnerKey>;

export const OwnedDatabaseState = z.enum(["found", "created", "trashed"]);
export type OwnedDatabaseState = z.infer<typeof OwnedDatabaseState>;

// The same owned database of the same workspace always gets the same ids, so two devices that
// make it before they have met make one database. `part`: "database", "title", "view" or
// "role:<role>".
export function ownedId(workspaceId: string, owner: OwnerKey, part: string): string {
  return uuidFromBits(
    hash128(
      `lydie:owned\u0000${hashSpelling(workspaceId)}\u0000${owner.plugin}\u0000${owner.key}\u0000${part}`,
    ),
  );
}

export function sameOwner(a: OwnerKey | null | undefined, b: OwnerKey): boolean {
  return a?.plugin === b.plugin && a.key === b.key;
}

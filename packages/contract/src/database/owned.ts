import { z } from "zod";

import { parseActorRef, personBehind, Title } from "../entities.ts";
import { hash128 } from "../getting-started.ts";
import { hashSpelling, uuidFromBits } from "../ids.ts";
import {
  DatabaseOwner,
  PropertyConfigInput,
  PropertyKeyName,
  PropertyType,
  ViewType,
} from "./entities.ts";
import type { Database } from "./entities.ts";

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

// Who a folder or browser workspace runs as: one person, whose everything in it is.
const LOCAL_PERSON = "local";

// The same person's owned database in the same workspace always gets the same ids, so two devices that
// make it before they have met make one, and two people never make the same. Never change what goes in:
// a device that updates would make a second one beside the first. `part`: "database", "title", "view" or
// "role:<role>".
export function ownedId(
  workspaceId: string,
  person: string,
  owner: OwnerKey,
  part: string,
): string {
  const parts = [hashSpelling(workspaceId), person, owner.plugin, owner.key, part];
  return uuidFromBits(hash128(["lydie:owned", ...parts].join("\u0000")));
}

export function sameOwner(a: OwnerKey | null | undefined, b: OwnerKey): boolean {
  return a?.plugin === b.plugin && a.key === b.key;
}

// Where a hosted page stands: neither while the server has not placed it yet, and in a folder.
export type PageStanding = { teamspaceId?: string | null; privateOwnerId?: string | null };
type Candidate = Pick<Database, "id" | "config" | "createdAt" | "createdBy">;

// A plugin's database is private to its person. The marker does not say whose it is, since whoever may
// edit the database writes it: one a colleague shares, or one in a teamspace, is an ordinary collection
// to everyone here.
export function isPersonsOwn(
  person: string,
  { createdBy }: Pick<Database, "createdBy">,
  { teamspaceId, privateOwnerId }: PageStanding,
): boolean {
  if (person === LOCAL_PERSON) return true;
  if (teamspaceId || privateOwnerId) return !teamspaceId && privateOwnerId === person;
  return !!createdBy && personBehind(parseActorRef(createdBy)) === person;
}

// The person's databases with the marker, the one the plugin shows first: the oldest.
export function ownedBy<T extends Candidate>(
  person: string,
  owner: OwnerKey,
  databases: readonly T[],
  spaceOf: (database: T) => PageStanding,
): T[] {
  return databases
    .filter((d) => sameOwner(d.config.owner, owner) && isPersonsOwn(person, d, spaceOf(d)))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

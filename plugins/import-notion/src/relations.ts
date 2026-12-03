// The two sides of Notion's two-way relations. An export has each side as a property of its own and
// does not say which belong together, or that they do: their links do, since Notion keeps the same
// ones on both sides.
import type { PropertyConfigInput, PropertyValue } from "@lydie/plugin-api/databases";
import type { ImportDatabase, ImportProperty } from "@lydie/plugin-api/import";

export type RelatedDatabase = {
  id: string;
  title: string;
  database: ImportDatabase;
  values: ReadonlyMap<string, Record<string, PropertyValue>>;
};

type Side = {
  in: RelatedDatabase;
  property: ImportProperty;
  relation: NonNullable<PropertyConfigInput["relation"]>;
  // "row page", and the same links as the other side has them.
  links: Set<string>;
  mirrored: Set<string>;
};

function sidesOf(databases: readonly RelatedDatabase[]): Side[] {
  const rows = new Map(databases.map((d) => [d.id, d.values]));
  return databases.flatMap((d) =>
    d.database.properties.flatMap((property): Side[] => {
      const relation = property.config?.relation;
      if (property.type !== "relation" || !relation) return [];
      const links = new Set<string>();
      const mirrored = new Set<string>();
      for (const [row, values] of d.values) {
        const pages = values[property.id];
        for (const page of Array.isArray(pages) ? pages : []) {
          // A page that is elsewhere now has no other side.
          if (!rows.get(relation.databaseId)?.has(page)) continue;
          links.add(`${row} ${page}`);
          mirrored.add(`${page} ${row}`);
        }
      }
      return [{ in: d, property, relation, links, mirrored }];
    }),
  );
}

function shared(a: Side, b: Side): number {
  let count = 0;
  for (const link of a.links) if (b.mirrored.has(link)) count++;
  return count;
}

// Makes two-way the relations whose links are each other's, and no third one's. Those that only
// nearly are, or are the same as several, stay apart, with a warning.
export function pairRelations(
  databases: readonly RelatedDatabase[],
  warn: (message: string, source?: string) => void,
): void {
  const sides = sidesOf(databases);
  const facing = (a: Side) =>
    sides.filter(
      (b) => b !== a && b.in.id === a.relation.databaseId && b.relation.databaseId === a.in.id,
    );
  const same = new Map(
    sides.map((a) => [
      a,
      facing(a).filter((b) => a.links.size === b.links.size && shared(a, b) === a.links.size),
    ]),
  );
  const paired = new Set<Side>();
  for (const [a, matches] of same) {
    const b = matches[0];
    if (!b || matches.length > 1 || same.get(b)!.length > 1) continue;
    a.relation.twoWay = true;
    a.relation.reversePropertyId = b.property.id;
    paired.add(a);
  }
  for (const [index, a] of sides.entries()) {
    if (paired.has(a)) continue;
    const alike = facing(a).filter((b) => {
      if (paired.has(b) || sides.indexOf(b) < index) return false;
      const count = shared(a, b);
      return count > 0 && count * 2 >= a.links.size + b.links.size - count;
    });
    if (alike.length === 0) continue;
    const others = alike.map((b) => `“${b.property.name}”`).join(" and ");
    warn(
      `“${a.property.name}” and ${others} in “${alike[0]!.in.title}” link many of the same pages, ` +
        "but the export doesn't say which belong together. They were imported as separate " +
        "relations: changing one doesn't change the other.",
      a.in.title,
    );
  }
}

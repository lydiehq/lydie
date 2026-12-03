import { expect, test } from "bun:test";

import type { ImportWarning } from "@lydie/plugin-api/import";

import { pairRelations } from "./relations.ts";
import type { RelatedDatabase } from "./relations.ts";

// { Tasks: { "Project → Projects": { write: ["site"] } } }: a relation's links, by row.
type Links = Record<string, Record<string, Record<string, string[]>>>;

function pair(input: Links, rows: Record<string, string[]>) {
  const databases = Object.entries(input).map(([id, relations]): RelatedDatabase => {
    const names = Object.keys(relations).map((key) => key.split(" → ") as [string, string]);
    return {
      id,
      title: id,
      database: {
        properties: names.map(([name, databaseId]) => ({
          id: `${id}.${name}`,
          name,
          type: "relation",
          config: { relation: { databaseId } },
        })),
      },
      values: new Map(
        rows[id]!.map((row) => [
          row,
          Object.fromEntries(
            Object.entries(relations).flatMap(([key, links]) =>
              links[row] ? [[`${id}.${key.split(" → ")[0]}`, links[row]]] : [],
            ),
          ),
        ]),
      ),
    };
  });
  const warnings: ImportWarning[] = [];
  pairRelations(databases, (message, source) => warnings.push({ message, source }));
  const pairs = databases.flatMap((d) =>
    d.database.properties.flatMap((p) => {
      const relation = p.config!.relation!;
      return relation.twoWay ? [`${p.id} = ${relation.reversePropertyId}`] : [];
    }),
  );
  return { pairs, warnings };
}

const ROWS = { Tasks: ["write", "ship", "test"], Projects: ["site", "app"] };

test("relations with each other's links are two sides of one", () => {
  const { pairs, warnings } = pair(
    {
      Tasks: {
        "Project → Projects": { write: ["site"], ship: ["site"], test: ["app"] },
        "Blocked by → Tasks": { ship: ["write"] },
        "Blocking → Tasks": { write: ["ship"] },
      },
      // In another order, and with a page that is not a row there.
      Projects: { "Tasks → Tasks": { site: ["ship", "write", "gone"], app: ["test"] } },
    },
    ROWS,
  );
  expect(pairs).toEqual([
    "Tasks.Project = Projects.Tasks",
    "Tasks.Blocked by = Tasks.Blocking",
    "Tasks.Blocking = Tasks.Blocked by",
    "Projects.Tasks = Tasks.Project",
  ]);
  expect(warnings).toEqual([]);
});

test("relations with other links, and one that is its own mirror, stay one-way", () => {
  const { pairs, warnings } = pair(
    {
      Tasks: {
        "Project → Projects": { write: ["site"], ship: ["site"], test: ["site"] },
        "Related → Tasks": { write: ["ship"], ship: ["write"] },
      },
      Projects: { "Next → Tasks": { site: ["write"] } },
    },
    ROWS,
  );
  expect(pairs).toEqual([]);
  expect(warnings).toEqual([]);
});

test("relations that nearly match, or match several, stay one-way with a warning", () => {
  const nearly = pair(
    {
      Tasks: { "Project → Projects": { write: ["site"], ship: ["site"], test: ["app"] } },
      Projects: { "Tasks → Tasks": { site: ["write", "ship"] } },
    },
    ROWS,
  );
  expect(nearly.pairs).toEqual([]);
  expect(nearly.warnings).toEqual([
    { source: "Tasks", message: expect.stringContaining("“Project” and “Tasks” in “Projects”") },
  ]);

  const several = pair(
    {
      Tasks: { "Project → Projects": { write: ["site"] } },
      Projects: { "Tasks → Tasks": { site: ["write"] }, "Next → Tasks": { site: ["write"] } },
    },
    ROWS,
  );
  expect(several.pairs).toEqual([]);
  expect(several.warnings).toEqual([
    { source: "Tasks", message: expect.stringContaining("“Project” and “Tasks” and “Next”") },
  ]);
});

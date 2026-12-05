import { expect, test } from "bun:test";

import { csvImportPlan } from "./table-plan.ts";

test("each file a collection, its lines pages with values by property id", async () => {
  const plan = await csvImportPlan([
    new File(["Name,Points\nAda,3\nGrace,\n"], "People.csv"),
    new File(["Only a header\n"], "Empty.csv"),
  ]);
  expect(plan.rootTitle).toBe("CSV");
  const [collection, ada, grace] = plan.pages;
  expect(plan.pages).toHaveLength(3);
  expect(collection).toMatchObject({ parentId: null, title: "People" });
  const points = collection!.database!.properties[0]!;
  expect(points).toMatchObject({ name: "Points", type: "number" });
  expect(collection!.database!.titleName).toBe("Name");
  expect(ada).toMatchObject({ parentId: collection!.id, title: "Ada", values: { [points.id]: 3 } });
  expect(grace!.values).toEqual({});
  expect(plan.warnings).toEqual([
    { source: "Empty.csv", message: "No lines under the first one: left out." },
  ]);
});

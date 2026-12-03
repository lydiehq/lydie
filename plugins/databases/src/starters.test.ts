import { describe, expect, test } from "bun:test";

import { addDays, BLANK_STARTER, starters } from "./starters.ts";
import type { StarterCollection } from "./starters.ts";

const all = starters("2026-12-30");

// Every property a collection ends up with, the other side of relations and rollups included.
function propertyNames(collection: StarterCollection, siblings: StarterCollection[]): string[] {
  return [
    "Name",
    ...collection.properties.map((p) => p.name),
    ...(collection.relations ?? []).map((r) => r.name),
    ...siblings.flatMap((s) =>
      (s.relations ?? []).filter((r) => r.to === collection.key).map((r) => r.reverseName),
    ),
    ...(collection.rollups ?? []).map((r) => r.name),
  ];
}

describe("starters", () => {
  test("blank comes first and is empty; ids and titles are unique", () => {
    expect(all[0]!.id).toBe(BLANK_STARTER);
    expect(all[0]!.collections[0]!.properties).toEqual([]);
    expect(new Set(all.map((s) => s.id)).size).toBe(all.length);
    const titles = all.flatMap((s) => s.collections.map((c) => c.title));
    expect(new Set(titles).size).toBe(titles.length);
  });

  for (const starter of all.slice(1)) {
    test(`${starter.name}: small, and names only what it has`, () => {
      expect(starter.collections.map((c) => c.key)).toContain(starter.opens);
      for (const [i, collection] of starter.collections.entries()) {
        const names = propertyNames(collection, starter.collections);
        expect(new Set(names).size).toBe(names.length);
        // Without the title.
        expect(names.length - 1).toBeGreaterThanOrEqual(3);
        expect(names.length - 1).toBeLessThanOrEqual(8);
        expect([2, 3]).toContain(collection.views.length);
        expect(collection.pages?.length ?? 0).toBeLessThanOrEqual(3);
        expect(collection.templates?.length ?? 0).toBeLessThanOrEqual(2);

        for (const { config } of collection.views) {
          const used = [
            config?.groupBy?.propertyId,
            ...(config?.sorts ?? []).map((s) => s.propertyId),
            ...Object.keys(config?.summaries ?? {}),
            config?.layout?.calendarPropertyId,
            config?.layout?.cover?.type === "property" ? config.layout.cover.propertyId : undefined,
          ].filter((ref) => ref !== undefined);
          for (const ref of used) expect(names).toContain(ref);
        }

        // Relations point back, so the other collection is there when they are made.
        const before = starter.collections.slice(0, i);
        for (const r of collection.relations ?? []) {
          expect(before.map((c) => c.key)).toContain(r.to);
        }
        for (const page of [...(collection.templates ?? []), ...(collection.pages ?? [])]) {
          for (const [name, value] of Object.entries(page.values ?? {})) {
            const property = collection.properties.find((p) => p.name === name);
            expect(property).toBeDefined();
            const options = property!.config?.options;
            if (options) expect(options.map((o) => o.name)).toContain(value as string);
          }
          for (const [name, titles] of Object.entries(page.links ?? {})) {
            const to = collection.relations!.find((r) => r.name === name)!.to;
            const pages = before.find((c) => c.key === to)!.pages!.map((p) => p.title);
            for (const title of titles) expect(pages).toContain(title);
          }
        }
      }
    });
  }

  test("example dates follow today", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    const post = all.find((s) => s.id === "content-calendar")!.collections[0]!.pages![0]!;
    expect(post.values!["Publish date"]).toBe("2027-01-01");
  });
});

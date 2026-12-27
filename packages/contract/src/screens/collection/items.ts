import type { BodyOf, CollectionSection } from "./contract.ts";

export type CollectionItem =
  { kind: "group"; section: CollectionSection } | { kind: "row"; position: number };

// A list or a table as one column of headings and rows, which is what `showItems` counts in.
export function itemsOf({
  grouped,
  total,
  sections,
}: Pick<BodyOf<"list">, "grouped" | "total" | "sections">): CollectionItem[] {
  const rows = (start: number, count: number) =>
    Array.from({ length: count }, (_, i): CollectionItem => ({
      kind: "row",
      position: start + i,
    }));
  if (!grouped) return rows(0, total);
  return sections.flatMap((section): CollectionItem[] => [
    { kind: "group", section },
    ...(section.collapsed ? [] : rows(section.start, section.count)),
  ]);
}

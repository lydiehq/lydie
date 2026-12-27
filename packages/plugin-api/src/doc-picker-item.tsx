import type { PickerItem } from "@lydie/ui";

import { DocIcon } from "./page-icon.tsx";
import { useQuery } from "./react.tsx";

// A document as a row of a `PickerDialog` (palette, quick switcher, link pickers): its title and
// icon, so documents look the same in every list. Without `properties` (a search hit) the row
// reads the document's own, so its page icon shows; `null` means it has none.
export function docPickerItem(
  doc: { id: string; title: string; properties?: Record<string, unknown> | null },
  extra: Partial<PickerItem> = {},
): PickerItem {
  return {
    id: doc.id,
    title: doc.title || "Untitled",
    icon:
      doc.properties === undefined ? (
        <StoredDocIcon id={doc.id} />
      ) : (
        <DocIcon id={doc.id} properties={doc.properties} />
      ),
    ...extra,
  };
}

function StoredDocIcon({ id }: { id: string }) {
  const properties = useQuery("doc.get", { id }).data[0]?.document.properties;
  return <DocIcon id={id} properties={properties} />;
}

// "Move to a collection…" under a page's own properties: the page goes under the chosen
// collection, whose properties it then has (its own keys show under "Not in {Collection}").
// Collections are made as collections; a page is never turned into one from here.
import { confirmMove, useApp, useOps, useQuery } from "@lydie/plugin-api";
import type { AppApi, Document } from "@lydie/plugin-api";
import { PickerDialog } from "@lydie/plugin-api/ui";
import { useState } from "react";

export const TYPES_KEY = "types";

export function notifyFailure(app: AppApi) {
  return (error: unknown) =>
    app.notify({
      title: "Could not save",
      description: error instanceof Error ? error.message : String(error),
      kind: "error",
    });
}

export function MoveToCollection({ doc, onClose }: { doc: Document; onClose: () => void }) {
  const app = useApp();
  const ops = useOps();
  const [query, setQuery] = useState("");
  const { data, isLoading } = useQuery("database.list", { workspaceId: doc.workspaceId });
  const q = query.trim().toLowerCase();
  const items = data
    .filter((d) => d.id !== doc.id && d.title.toLowerCase().includes(q))
    .map((d) => ({ id: d.id, title: d.title || "Untitled" }));
  return (
    <PickerDialog
      label="Move to a collection"
      placeholder="Search collections…"
      query={query}
      onQueryChange={setQuery}
      items={items}
      isLoading={isLoading}
      emptyText="No collections"
      onClose={onClose}
      onSelect={(item) => {
        onClose();
        confirmMove(app, [doc.id], { parentId: item.id })
          .then((yes) => {
            if (yes)
              return ops.doc.move(
                { id: doc.id, parentId: item.id },
                { label: `Move to ${item.title}` },
              );
            return undefined;
          })
          .catch(notifyFailure(app));
      }}
    />
  );
}

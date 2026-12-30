import { findScore } from "@lydie/plugin-api";
import type { FindCandidate } from "@lydie/plugin-api";
import { Autocomplete, AutocompleteItem, ListBox, SearchField } from "@lydie/plugin-api/ui";
import { useState } from "react";

const TOP = "top";
const SHOWN = 8;

type Row = { id: string; title: string; path: string };

// The pages a query finds, best first; without one, the pages changed last.
export function rowsFor(candidates: readonly FindCandidate[], query: string): Row[] {
  const q = query.trim().toLowerCase();
  const ranked = q
    ? candidates
        .map((c) => ({ c, score: findScore(q, c) }))
        .filter((x): x is { c: FindCandidate; score: number } => x.score !== null)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.c)
    : [...candidates].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return ranked
    .slice(0, SHOWN)
    .map((c) => ({ id: c.id, title: c.title || "Untitled", path: c.path }));
}

type Props = {
  // "page": the page a new page goes under, or the top level. "append": the page to add to.
  mode: "page" | "append";
  candidates: readonly FindCandidate[] | null;
  // null: the top level ("page" only).
  onPick: (id: string | null) => void;
  onCancel: () => void;
};

export function DestinationPicker({ mode, candidates, onPick, onCancel }: Props) {
  const [query, setQuery] = useState("");
  const rows = rowsFor(candidates ?? [], query);
  const items: Row[] =
    mode === "page" && !query.trim()
      ? [{ id: TOP, title: "The top level", path: "" }, ...rows]
      : rows;
  const label = mode === "page" ? "Put the new page in" : "Add to the page";

  return (
    <div
      className="flex flex-col gap-2"
      // Escape goes back to the text instead of closing the box.
      onKeyDownCapture={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <Autocomplete inputValue={query} onInputChange={setQuery}>
        {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- opened to search at once */}
        <SearchField aria-label={label} placeholder={`${label}…`} size="sm" autoFocus />
        {items.length > 0 ? (
          <ListBox
            aria-label="Pages"
            items={items}
            className="p-0"
            onAction={(key) => onPick(key === TOP ? null : String(key))}
          >
            {(row) => (
              <AutocompleteItem
                id={row.id}
                textValue={row.title}
                className="flex items-baseline gap-2 px-2 py-1.5"
              >
                <span className="truncate text-sm text-gray-900">{row.title}</span>
                {row.path && <span className="truncate text-xs text-gray-500">{row.path}</span>}
              </AutocompleteItem>
            )}
          </ListBox>
        ) : (
          <p className="px-2 py-1.5 text-sm text-gray-500">
            {candidates ? "No pages" : "Loading pages…"}
          </p>
        )}
      </Autocomplete>
    </div>
  );
}

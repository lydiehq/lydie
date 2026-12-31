// Picks a page by typing its name, in place of what asked for one.
import { Autocomplete, AutocompleteItem, ListBox, SearchField } from "@lydie/ui";
import { useState } from "react";

import { findScore } from "./find.ts";
import type { FindCandidate } from "./find.ts";

const SHOWN = 8;

type Row = { id: string; title: string; path: string };

// The pages a query finds, best first; without one, the pages changed last.
function rowsFor(candidates: readonly FindCandidate[], query: string): Row[] {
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
  label: string;
  // What can be picked besides a page (the top level), listed first until something is typed.
  tops?: readonly { id: string; title: string }[];
  // Null while they load (`loadFindCandidates`).
  candidates: readonly FindCandidate[] | null;
  // A page's id, or one of `tops`.
  onPick: (id: string) => void;
  onCancel: () => void;
};

export function PagePicker({ label, tops = [], candidates, onPick, onCancel }: Props) {
  const [query, setQuery] = useState("");
  const rows = rowsFor(candidates ?? [], query);
  const items: Row[] = query.trim()
    ? rows
    : [...tops.map((top) => ({ ...top, path: "" })), ...rows];

  return (
    <div
      className="flex flex-col gap-2"
      // Escape goes back to what asked, instead of closing the box it is in.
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
            onAction={(key) => onPick(String(key))}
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

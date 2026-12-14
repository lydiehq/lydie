// "Add from Open Library…": search a lookup source and add results as pages of the collection.
import { useApp, useImageUrl } from "@lydie/plugin-api";
import { useDatabase } from "@lydie/plugin-api/databases";
import {
  LINK_FIELD,
  normalizeLink,
  readRows,
  resolveFields,
  sourceContext,
} from "@lydie/plugin-api/sources";
import type { SourceItem } from "@lydie/plugin-api/sources";
import { Button, CheckRegular, Dialog, Heading, Modal, SearchField } from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";

import { addFromLookup, errorText } from "./run.ts";
import { sourceById } from "./sources/index.ts";

export type AddProps = { databaseId: string; connector: string; settings: Record<string, string> };

const DEBOUNCE_MS = 300;

type Search =
  | { state: "idle" }
  | { state: "searching"; query: string }
  | { state: "done"; query: string; items: SourceItem[] }
  | { state: "error"; query: string; message: string };

export function AddDialog({ close, props }: { close: () => void; props: unknown }) {
  const app = useApp();
  const { databaseId, connector, settings } = props as AddProps;
  const source = sourceById(connector);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<Search>({ state: "idle" });
  // Links already in the collection (normalised), and the ones added from this dialog.
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState<string | null>(null);
  const latest = useRef(0);

  const { definition } = useDatabase(databaseId);
  const linkKey = definition
    ? (resolveFields(definition.properties, []).keys.get(LINK_FIELD.key)?.key ?? LINK_FIELD.key)
    : null;
  useEffect(() => {
    if (!linkKey) return;
    void readRows(app.backend, databaseId).then((rows) => {
      const links = rows.flatMap((r) => {
        const link = r.properties[linkKey];
        return typeof link === "string" && link ? [normalizeLink(link)] : [];
      });
      setAdded((prev) => new Set([...prev, ...links]));
    });
  }, [app, databaseId, linkKey]);

  useEffect(() => {
    const q = query.trim();
    if (!source?.search || !q) return;
    const id = ++latest.current;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      source.search!(q, settings, sourceContext(app, source, controller.signal)).then(
        (items) => id === latest.current && setSearch({ state: "done", query: q, items }),
        (error: unknown) =>
          id === latest.current &&
          !controller.signal.aborted &&
          setSearch({ state: "error", query: q, message: errorText(error) }),
      );
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [app, query, settings, source]);

  if (!source) return null;
  // An emptied field shows the start again, whatever the last search found; a changed one is
  // searching from the first keystroke, not showing the results of what it said before.
  const q = query.trim();
  const shown: Search = !q
    ? { state: "idle" }
    : search.state !== "idle" && search.query === q
      ? search
      : { state: "searching", query: q };

  // A promise chain, not try/finally: the React Compiler skips components with try blocks.
  const add = (item: SourceItem) => {
    setAdding(item.link);
    addFromLookup(app, databaseId, source, item)
      .then(
        () => setAdded((prev) => new Set([...prev, normalizeLink(item.link)])),
        (error: unknown) =>
          app.notify({
            kind: "error",
            title: `Could not add “${item.title}”`,
            description: errorText(error),
          }),
      )
      .finally(() => setAdding(null));
  };

  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="md">
      <Dialog aria-label={`Add from ${source.name}`} className="flex flex-col gap-3 p-5">
        <Heading slot="title" className="text-base font-medium text-gray-900">
          Add from {source.name}
        </Heading>
        <SearchField
          aria-label={`Search ${source.name}`}
          placeholder="Search by title or author"
          value={query}
          onChange={setQuery}
          autoFocus
        />
        <div className="-mx-2 h-[min(26rem,60vh)] overflow-y-auto" data-testid="add-results">
          {shown.state === "idle" && (
            <p className="px-2 py-6 text-center text-sm text-gray-500">{source.description}</p>
          )}
          {shown.state === "searching" && (
            <p className="px-2 py-6 text-center text-sm text-gray-500">Searching…</p>
          )}
          {shown.state === "error" && (
            <p role="alert" className="px-2 py-6 text-center text-sm text-red-600">
              {shown.message}
            </p>
          )}
          {shown.state === "done" && shown.items.length === 0 && (
            <p className="px-2 py-6 text-center text-sm text-gray-500">
              Nothing found for “{shown.query}”.
            </p>
          )}
          {shown.state === "done" && (
            <ul className="flex flex-col">
              {shown.items.map((item) => {
                const isAdded = added.has(normalizeLink(item.link));
                return (
                  <li
                    key={item.link}
                    className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-gray-950/[0.03]"
                  >
                    <div className="h-14 w-10 shrink-0 overflow-hidden rounded-sm bg-gray-950/5">
                      {item.image && <ResultImage src={item.image} />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-gray-900">{item.title}</p>
                      {item.subtitle && (
                        <p className="truncate text-xs text-gray-500">{item.subtitle}</p>
                      )}
                    </div>
                    {isAdded ? (
                      <span className="flex items-center gap-1 px-2 text-xs text-gray-500">
                        <CheckRegular className="size-3.5" />
                        Added
                      </span>
                    ) : (
                      <Button
                        size="xs"
                        variant="secondary"
                        aria-label={`Add ${item.title}`}
                        isPending={adding === item.link}
                        isDisabled={adding !== null && adding !== item.link}
                        onPress={() => add(item)}
                      >
                        Add
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex justify-end">
          <Button size="sm" variant="secondary" onPress={close}>
            Done
          </Button>
        </div>
      </Dialog>
    </Modal>
  );
}

function ResultImage({ src }: { src: string }) {
  const url = useImageUrl(src);
  return url ? <img src={url} alt="" className="size-full object-cover" loading="lazy" /> : null;
}

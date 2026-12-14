import {
  definePlugin,
  docPath,
  docPreviewTarget,
  filePath,
  pageLinkProps,
  useApp,
  useHoverPreview,
  useQuery,
  useTabState,
  useWorkspace,
} from "@lydie/plugin-api";
import type { SearchHit, ViewProps } from "@lydie/plugin-api";
import {
  Autocomplete,
  AutocompleteItem,
  EmptyState,
  ErrorState,
  FileRegular,
  ListBox,
  NoResultsIllustration,
  Search2Regular,
  SearchField,
  SearchIllustration,
} from "@lydie/plugin-api/ui";
import { memo, useDeferredValue } from "react";
import type { MouseEvent } from "react";

// `<mark>` is the only markup in snippets; render it without innerHTML.
function Snippet({ text }: { text: string }) {
  const parts = text.split(/(<mark>.*?<\/mark>)/g);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith("<mark>") ? (
          <mark key={i} className="rounded bg-yellow-100 px-0.5 text-gray-900">
            {part.slice(6, -7)}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

// A match inside a file: the file by name, the page it is on, and the document it belongs to.
// Opens the file at that page.
const FileResult = memo(function FileResult({
  hit,
  file,
}: {
  hit: SearchHit;
  file: NonNullable<SearchHit["attachment"]>;
}) {
  const app = useApp();
  const link = pageLinkProps(app, filePath(file.id, file.page));
  return (
    <AutocompleteItem
      id={`${hit.id}:${file.id}`}
      href={link.href}
      textValue={file.filename}
      onClickCapture={link.onClick}
      onAuxClick={link.onAuxClick}
      data-testid="search-result"
      data-kind="file"
      className="flex flex-col items-start gap-0.5 px-3 py-2"
    >
      <span className="flex max-w-full items-center gap-1.5 text-sm font-medium text-gray-900">
        <FileRegular aria-hidden className="size-4 shrink-0 text-gray-500" />
        <span className="truncate">{file.filename}</span>
      </span>
      <span className="text-xs text-gray-500">
        {/* A picture has one page; saying so would be noise. */}
        {/\.pdf$/i.test(file.filename) ? `Page ${file.page} · ` : ""}in {hit.title || "Untitled"}
      </span>
      <span className="line-clamp-2 text-xs text-gray-500">
        <Snippet text={hit.snippet} />
      </span>
    </AutocompleteItem>
  );
});

// A link row: Enter on the highlighted result clicks its link (React Aria), with the keys' modifiers.
const Result = memo(function Result({ hit }: { hit: SearchHit }) {
  const app = useApp();
  const { trigger, preview } = useHoverPreview(docPreviewTarget(hit.id));
  const link = pageLinkProps(app, docPath(hit.id), { title: hit.title });
  // The preview card is a portal inside the row: its clicks reach the row's handlers in React.
  const own = (event: MouseEvent<HTMLElement>) =>
    event.currentTarget.contains(event.target as Node);
  return (
    <AutocompleteItem
      id={hit.id}
      href={link.href}
      textValue={hit.title || "Untitled"}
      onClickCapture={(event) => {
        if (own(event)) link.onClick(event);
      }}
      onAuxClick={(event) => {
        if (own(event)) link.onAuxClick(event);
      }}
      onPointerEnter={trigger.onPointerEnter}
      onPointerLeave={trigger.onPointerLeave}
      data-testid="search-result"
      className="flex flex-col items-start gap-0.5 px-3 py-2"
    >
      {preview}
      <span className="text-sm font-medium text-gray-900">{hit.title || "Untitled"}</span>
      <span className="line-clamp-2 text-xs text-gray-500">
        <Snippet text={hit.snippet} />
      </span>
    </AutocompleteItem>
  );
});

function SearchView({ tab }: ViewProps) {
  const workspace = useWorkspace();
  const [query, setQuery] = useTabState("query", "");
  const deferred = useDeferredValue(query.trim());
  const { data, isLoading, error } = useQuery(
    "doc.search",
    deferred
      ? { workspaceId: workspace.workspaceId, text: deferred, limit: 50, files: true }
      : null,
  );
  return (
    <Autocomplete inputValue={query} onInputChange={setQuery}>
      <div
        className="mx-auto flex min-h-0 w-full max-w-[720px] grow flex-col gap-3 px-6 pt-10"
        data-testid="search-view"
      >
        <SearchField
          aria-label="Search documents"
          placeholder="Search all documents"
          autoFocus={tab.isActive}
        />
        <div className="min-h-0 grow overflow-y-auto pb-8">
          {error ? (
            <ErrorState title="Search failed" error={error} />
          ) : !deferred ? (
            <EmptyState
              illustration={<SearchIllustration />}
              title="Search titles, text and files"
              description="Results update as you type."
            />
          ) : data.length === 0 && !isLoading ? (
            <EmptyState
              illustration={<NoResultsIllustration />}
              title="No results"
              description={`Nothing matches “${deferred}”.`}
            />
          ) : (
            <ListBox aria-label="Search results" items={data} className="p-0">
              {(hit) =>
                hit.attachment ? (
                  <FileResult hit={hit} file={hit.attachment} />
                ) : (
                  <Result hit={hit} />
                )
              }
            </ListBox>
          )}
        </div>
      </div>
    </Autocomplete>
  );
}

export const searchPlugin = definePlugin({
  id: "search",
  name: "Search",
  description: "Full-text search over titles, bodies and the text inside attached files.",
  activate(ctx) {
    ctx.views.register({
      path: "/search",
      component: SearchView,
      title: "Search",
      icon: <Search2Regular />,
    });
    ctx.commands.register({
      id: "search.open",
      title: "Search documents",
      icon: <Search2Regular />,
      group: "Navigation",
      // And Linear's /, outside text.
      keybinding: ["Mod+Shift+F", "/"],
      operation: "doc.search",
      run({ app }) {
        app.open("/search", { mode: "tab" });
      },
    });
  },
});

export default searchPlugin;

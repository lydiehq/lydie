import {
  definePlugin,
  docPath,
  docPreviewTarget,
  linkMode,
  pageLinkProps,
  prefetchDoc,
  recentKey,
  useApp,
  useHoverPreview,
  useTabState,
} from "@lydie/plugin-api";
import type { Opened, ViewProps } from "@lydie/plugin-api";
import {
  pagePlaces,
  searchScreen,
  showToast,
  unhandled,
  useScreen,
} from "@lydie/plugin-api/screens";
import type {
  PageHit,
  ScreenDef,
  SearchAction,
  SearchEffect,
  SearchState,
} from "@lydie/plugin-api/screens";
import {
  Autocomplete,
  AutocompleteItem,
  Button,
  EmptyState,
  ListBox,
  NoResultsIllustration,
  Search2Regular,
  SearchField,
  SearchIllustration,
} from "@lydie/plugin-api/ui";
import { useState } from "react";
import type { MouseEvent } from "react";

const search: ScreenDef<string, SearchState, SearchAction, SearchEffect> = {
  open(first, { app, backend, ...ports }) {
    const { workspaceId, hosted } = ports;
    const account = hosted ? app.services?.account : undefined;
    const signedIn = account?.state.get();
    const me = signedIn && signedIn.status !== "signed-out" ? signedIn.user.id : null;
    const opened = () => app.storage.shared?.get<Opened[]>(recentKey(workspaceId)) ?? [];
    return searchScreen(
      {
        ...ports,
        tree: pagePlaces(backend, me, opened),
        search: async (text, limit) => [
          ...(await backend.query("doc.search", { workspaceId, text, limit })),
        ],
        // The backend's own search reads the texts that are on this device.
        searchHere: null,
        searchThere: account?.callContract
          ? async (query, limit) =>
              (await account.callContract!("doc.search", { workspaceId, query, limit })).hits
          : null,
        prefetch() {},
        report: (what, error) => console.error(`${what} failed`, error),
      },
      first,
    );
  },
  perform(effect, { app }) {
    switch (effect.type) {
      case "openPage":
        return app.openDoc(effect.page);
      case "preparePage":
        return void prefetchDoc(app.backend, effect.page, app.services?.collab);
      case "toast":
        return showToast(app, effect);
      case "haptic":
        return;
      default:
        return unhandled(effect);
    }
  },
};

function Snippet({ hit }: { hit: PageHit }) {
  return hit.snippet.map((part, i) =>
    part.marked ? (
      <mark key={i} className="rounded bg-yellow-100 px-0.5 text-gray-900">
        {part.text}
      </mark>
    ) : (
      <span key={i}>{part.text}</span>
    ),
  );
}

type ResultProps = { hit: PageHit; dispatch: (action: SearchAction) => void };

// A link row: Enter on the highlighted result clicks its link (React Aria), with the keys' modifiers.
function Result({ hit, dispatch }: ResultProps) {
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
      textValue={hit.title}
      onClickCapture={(event) => {
        if (!own(event)) return;
        // With modifiers it opens elsewhere, as any link does.
        if (linkMode(app, event) !== "replace") return link.onClick(event);
        event.preventDefault();
        dispatch({ type: "openPage", page: hit.id });
      }}
      onAuxClick={(event) => {
        if (own(event)) link.onAuxClick(event);
      }}
      onPointerDown={() => dispatch({ type: "pressPage", page: hit.id })}
      onPointerEnter={trigger.onPointerEnter}
      onPointerLeave={trigger.onPointerLeave}
      data-testid="search-result"
      className="flex flex-col items-start gap-0.5 px-3 py-2"
    >
      {preview}
      <span className="flex max-w-full items-baseline gap-2">
        {/* The path gives way first: a short title is shown whole beside a long one. */}
        <span
          className={`truncate text-sm font-medium text-gray-900 ${hit.where ? "max-w-[70%] shrink-0" : ""}`}
        >
          {hit.title}
        </span>
        {hit.where && <span className="truncate text-xs text-gray-500">{hit.where}</span>}
      </span>
      {hit.snippet.length > 0 && (
        <span dir="auto" className="line-clamp-2 text-xs [overflow-wrap:anywhere] text-gray-500">
          <Snippet hit={hit} />
        </span>
      )}
    </AutocompleteItem>
  );
}

function SearchView({ tab }: ViewProps) {
  const [query, setQuery] = useTabState("query", "");
  const [first] = useState(() => query.trim());
  const [state, dispatch] = useScreen(search, first);
  const { text, heading, hits, message, retry, create } = state;
  const createButton = create && (
    <Button size="sm" variant="secondary" onPress={() => dispatch({ type: "createPage" })}>
      {create}
    </Button>
  );
  return (
    <Autocomplete
      inputValue={query}
      onInputChange={(next) => {
        setQuery(next);
        dispatch({ type: "search", text: next });
      }}
    >
      <div
        className="mx-auto flex min-h-0 w-full max-w-[720px] grow flex-col gap-3 px-6 pt-10"
        data-testid="search-view"
      >
        <h1 className="sr-only">Search</h1>
        <SearchField
          aria-label="Search documents"
          placeholder="Search all documents"
          autoFocus={tab.isActive}
        />
        <div className="min-h-0 grow overflow-y-auto pb-8">
          {heading && <h2 className="px-3 pb-1 text-xs font-medium text-gray-500">{heading}</h2>}
          {state.phase === "empty" ? (
            text ? (
              <EmptyState
                illustration={<NoResultsIllustration />}
                title={message ?? ""}
                action={createButton}
              />
            ) : (
              <EmptyState
                illustration={<SearchIllustration />}
                title="Search titles and text"
                description="Results update as you type."
              />
            )
          ) : (
            <>
              <ListBox aria-label="Search results" items={hits} className="p-0">
                {(hit) => <Result hit={hit} dispatch={dispatch} />}
              </ListBox>
              {(message || retry || create) && (
                <div className="flex flex-col items-start gap-2 px-3 py-2">
                  {message && (
                    <p role="status" className="text-xs text-gray-500">
                      {message}
                    </p>
                  )}
                  {retry && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() => dispatch({ type: "retry" })}
                    >
                      {retry}
                    </Button>
                  )}
                  {createButton}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Autocomplete>
  );
}

export const searchPlugin = definePlugin({
  id: "search",
  name: "Search",
  description: "Full-text search over titles and bodies.",
  // Hosted: the texts that are not on this device, by the server.
  permissions: ["account"],
  activate(ctx) {
    ctx.views.register({
      path: "/search",
      component: SearchView,
      title: "Search",
      icon: <Search2Regular />,
      screen: { contract: "search", openWith: () => "", def: search },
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

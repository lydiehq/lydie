// A collection shown in another page: `![[Tasks.base]]` (first view) or `![[Tasks.base#Board]]`
// shows the live view with a compact toolbar, and "Open as page" opens the collection itself.
// `![[<id>.base]]` names one whatever its title (the slash items write it outside a folder:
// `embed-target.ts`).
// Personal view changes made here belong to this embed. Events stay inside the embed so the
// editor around it does not treat keys, clipboard or drags as its own.
import {
  docPath,
  pageFullWidthOf,
  PageLink,
  useApp,
  useIsDatabase,
  useQuery,
  useQuerySelect,
  useWorkspace,
} from "@lydie/plugin-api";
import { useDatabase } from "@lydie/plugin-api/databases";
import { buttonStyles, EmptyState } from "@lydie/plugin-api/ui";
import type { SyntheticEvent } from "react";

import { DatabaseScreen } from "./lazy.tsx";
import { ScreenSkeleton } from "./skeleton.tsx";

export function parseBaseTarget(target: string): { name: string; view: string | null } | null {
  const m = /^(.+?)\.base(?:#(.*))?$/i.exec(target.trim());
  if (!m) return null;
  const path = m[1]!.split("/");
  return { name: path.at(-1)!.trim(), view: m[2]?.trim() || null };
}

export function isBaseTarget(target: string): boolean {
  return parseBaseTarget(target) !== null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const stop = (event: SyntheticEvent) => event.stopPropagation();

export function InlineDatabase({ target, sourceId }: { target: string; sourceId?: string | null }) {
  const app = useApp();
  const workspace = useWorkspace();
  const parsed = parseBaseTarget(target);
  const { data: databases, isLoading } = useQuery("database.list", {
    workspaceId: workspace.workspaceId,
  });
  // The collection the page's own embed link resolved to (a path such as
  // `Reading list 2/Books.base` tells two collections with one title apart), else the first
  // collection with the name.
  const { data: links } = useQuery("doc.links", sourceId ? { id: sourceId } : null);
  const written = target.split("#")[0]!.trim().toLowerCase();
  const linked = links.find(
    (l) => l.kind === "embed" && l.targetRef.trim().toLowerCase() === written,
  )?.target?.id;
  const match = parsed
    ? (databases.find((d) => d.id === (linked ?? parsed.name.toLowerCase())) ??
      databases.find((d) => d.title.toLowerCase() === parsed.name.toLowerCase()))
    : undefined;
  const { definition } = useDatabase(match?.id ?? null);
  const sourceIsCollection = useIsDatabase(sourceId);
  // A chart named by the embed (`![[Reading.base#Pages per month]]`) is a dashboard card.
  const chart = definition?.views.find(
    (v) => v.type === "chart" && v.name.toLowerCase() === parsed?.view?.toLowerCase(),
  );
  // The page around it: the same query as its doc view, so this adds no read.
  const fullWidth = useQuerySelect(
    "doc.get",
    sourceId ? { id: sourceId, includeBody: true } : null,
    (s) => pageFullWidthOf(s.data[0]?.document.properties, sourceIsCollection),
  );

  const keys = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    // Undo/redo are the app's here, not the editor's.
    const mod = event.metaKey || event.ctrlKey;
    const inField = (event.target as HTMLElement).closest("input, textarea, select");
    if (mod && !inField && event.key.toLowerCase() === "z") {
      event.preventDefault();
      void app.runCommand(event.shiftKey ? "core.redo" : "core.undo");
    }
  };

  if (match && definition && chart) {
    return (
      <div
        // `data-embed-card`: the editor draws no box around it (the card is its own) and leaves
        // it in the text column, or in its column of a row of columns.
        className="group/card w-full min-w-0 rounded-xl border border-gray-950/[0.08] bg-elevated p-4 shadow-[0_1px_2px_rgb(0_0_0/0.04)]"
        data-embed-card=""
        data-testid="inline-chart"
        data-target={target}
        onKeyDown={keys}
        onMouseDown={stop}
        onDragStart={stop}
      >
        <DatabaseScreen
          definition={definition}
          compact
          initialViewName={chart.name}
          stateKey={`embed:${target}`}
          embedKey={`${sourceId ?? "none"}:${target}`}
          card={(view) => (
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-sm font-semibold text-gray-900">{view.name}</span>
              <PageLink
                path={docPath(match.id)}
                title={match.title}
                // `!`: the editor colours links inside its content.
                className="truncate text-xs text-gray-400! no-underline! hover:text-gray-700!"
              >
                {match.title}
              </PageLink>
              <PageLink
                path={docPath(match.id)}
                title={`Open ${match.title}`}
                className={buttonStyles({
                  variant: "ghost",
                  size: "xs",
                  className:
                    "ml-auto shrink-0 font-normal text-gray-400! no-underline! opacity-0 group-hover/card:opacity-100 hover:text-gray-800! focus-visible:opacity-100",
                })}
              >
                Open ↗
              </PageLink>
            </div>
          )}
        />
      </div>
    );
  }

  return (
    <div
      // `data-embed-bare`: the editor draws no box around it and gives it the page's whole width:
      // the title and bar keep to the text column (`data-embed-column`), the views start there
      // (`data-embed-inset`) and run on to the right when they are wider, and a table spans the
      // whole width, so it scrolls sideways from edge to edge.
      className="w-full min-w-0"
      data-embed-bare=""
      data-testid="inline-database"
      data-target={target}
      onKeyDown={keys}
      onKeyUp={stop}
      onBeforeInput={stop}
      onInput={stop}
      onCopy={stop}
      onCut={stop}
      onPaste={stop}
      onMouseDown={stop}
      onDragStart={stop}
      onDragOver={stop}
      onDrop={stop}
    >
      {!parsed ? null : !match ? (
        isLoading ? (
          <div data-embed-inset="">
            <ScreenSkeleton compact />
          </div>
        ) : (
          <div data-embed-inset="">
            <EmptyState
              title={
                UUID.test(parsed.name)
                  ? "This collection no longer exists"
                  : `No collection named “${parsed.name}”`
              }
              className="py-6"
            />
          </div>
        )
      ) : !definition ? (
        <div data-embed-inset="">
          <ScreenSkeleton compact />
        </div>
      ) : (
        <>
          <div className="group/embed flex items-center gap-2" data-embed-column="">
            <PageLink
              path={docPath(match.id)}
              title={match.title}
              className={buttonStyles({
                variant: "ghost",
                size: "md",
                className: "-ml-1.5 px-1.5 text-base font-semibold text-gray-900",
              })}
            >
              {match.title}
            </PageLink>
            <PageLink
              path={docPath(match.id)}
              title={match.title}
              className={buttonStyles({
                variant: "ghost",
                size: "xs",
                className: "ml-auto font-normal text-gray-400 hover:text-gray-800",
              })}
            >
              Open as page ↗
            </PageLink>
          </div>
          <div>
            <DatabaseScreen
              definition={definition}
              compact
              fullWidth={fullWidth}
              initialViewName={parsed.view}
              stateKey={`embed:${target}`}
              embedKey={`${sourceId ?? "none"}:${target}`}
            />
          </div>
        </>
      )}
    </div>
  );
}

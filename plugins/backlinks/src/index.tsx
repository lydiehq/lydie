import {
  cutText,
  definePlugin,
  docIdOf,
  docPath,
  docPreviewTarget,
  PageLink,
  useApp,
  useHoverPreview,
  useQuery,
  useQuerySelect,
  useWorkspace,
} from "@lydie/plugin-api";
import type { AppApi, Backlink, JSONContent, TabInfo } from "@lydie/plugin-api";
import {
  Button,
  EmptyState,
  Link2Regular,
  LoadingState,
  NoDocumentIllustration,
  sidebarSectionTitleClass,
} from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { mentionEdit } from "./mentions.ts";

const PAGE = 50;

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count?: number | string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-1 px-3 py-3">
      <h3 className={`px-1 ${sidebarSectionTitleClass}`}>
        {title}
        {count ? ` · ${count}` : ""}
      </h3>
      {children}
    </section>
  );
}

// A link to a document that previews it on hover.
function DocButton({ id, title }: { id: string; title: string }) {
  const { trigger, preview } = useHoverPreview(docPreviewTarget(id));
  return (
    <>
      <PageLink
        path={docPath(id)}
        title={title}
        {...trigger}
        className="max-w-full truncate rounded-md px-1 text-left text-sm font-medium text-gray-800 hover:bg-gray-950/5"
      >
        {title || "Untitled"}
      </PageLink>
      {preview}
    </>
  );
}

// Text with the links to the page (or the words found) marked.
type Part = { text: string; marked: boolean };

// The search's snippets mark what they found with <mark>.
function partsOfMarked(text: string): Part[] {
  return text
    .split(/(<mark>.*?<\/mark>)/g)
    .map((part) =>
      part.startsWith("<mark>")
        ? { text: part.slice(6, -7), marked: true }
        : { text: part, marked: false },
    );
}

function Snippet({ parts }: { parts: readonly Part[] }) {
  return (
    <span className="line-clamp-3 text-xs text-gray-500">
      {parts.map((part, i) =>
        part.marked ? (
          <mark key={i} className="rounded bg-yellow-100 px-0.5 text-gray-900">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </span>
  );
}

const key = (s: string) => (s.split("/").pop() ?? s).replace(/\.md$/i, "").trim().toLowerCase();

// Plain text of a block, with its links to `title` marked.
function blockParts(node: JSONContent, title: string): Part[] {
  if (node.type === "wikiLink") {
    const a = node.attrs as { target: string; alias: string | null; heading: string | null };
    const label = a.alias ?? [a.target, a.heading].filter(Boolean).join(" > ");
    return [{ text: label, marked: key(a.target) === key(title) }];
  }
  if (node.text !== undefined) {
    const link = node.marks?.find((m) => m.type === "link");
    const href = typeof link?.attrs?.href === "string" ? decodeURIComponent(link.attrs.href) : "";
    return [{ text: node.text, marked: Boolean(href) && key(href.split("#")[0]!) === key(title) }];
  }
  const sep = node.type === "paragraph" || node.type === "heading" ? "" : " ";
  return (node.content ?? []).flatMap((c, i) => {
    const parts = blockParts(c, title);
    return i > 0 && sep ? [{ text: sep, marked: false }, ...parts] : parts;
  });
}

const SNIPPET_LENGTH = 280;

function truncated(parts: readonly Part[]): Part[] {
  const out: Part[] = [];
  let room = SNIPPET_LENGTH;
  for (const part of parts) {
    if (room <= 0) break;
    out.push(part.text.length > room ? { ...part, text: cutText(part.text, room) } : part);
    room -= part.text.length;
  }
  return out;
}

// The snippets of a source body, by its version: parsing a whole body is the expensive part, and
// the same one comes back (a row scrolled in again, the panel of another page it links to).
const snippets = new Map<string, readonly (readonly Part[])[]>();
const SNIPPETS_KEPT = 200;

function snippetsOf(
  app: AppApi,
  sourceId: string,
  body: { markdown: string; version: string },
  title: string,
): readonly (readonly Part[])[] {
  const key = `${sourceId}\u0000${body.version}\u0000${title}`;
  let found = snippets.get(key);
  if (found) {
    snippets.delete(key);
  } else {
    found = (app.editor.fromMarkdown(body.markdown).content.content ?? [])
      .map((b) => blockParts(b, title))
      .filter((parts) => parts.some((part) => part.marked))
      .slice(0, 3)
      .map(truncated);
    if (snippets.size >= SNIPPETS_KEPT) snippets.delete(snippets.keys().next().value!);
  }
  snippets.set(key, found);
  return found;
}

// Whether the element has come near the visible part of its scroller (and stays true after).
function useNearView(ref: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (near || !el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { rootMargin: "200px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [near, ref]);
  return near;
}

// Where a source links here: the blocks around each link, read once the row is about to show
// (a panel of 50 sources reads and parses only the ones on screen).
function Context({ sourceId, title }: { sourceId: string; title: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const near = useNearView(ref);
  return (
    <div ref={ref} className="flex min-h-4 flex-col gap-0.5 pl-1">
      {near && <ContextSnippets sourceId={sourceId} title={title} />}
    </div>
  );
}

function ContextSnippets({ sourceId, title }: { sourceId: string; title: string }) {
  const app = useApp();
  const body = useQuerySelect(
    "doc.get",
    { id: sourceId, includeBody: true },
    (s) => s.data[0]?.body ?? null,
  );
  if (body === null) return null;
  return snippetsOf(app, sourceId, body, title).map((parts, i) => (
    <Snippet key={i} parts={parts} />
  ));
}

function PartBadge({ link, targetId }: { link: Backlink; targetId: string }) {
  const app = useApp();
  const part = link.targetBlockId ? `^${link.targetBlockId}` : link.targetHeading;
  if (!part) return null;
  return (
    <Button
      size="xs"
      variant="ghost"
      tooltip="Go to the linked part"
      onPress={() =>
        app.open(
          docPath(targetId, {
            blockId: link.targetBlockId ?? undefined,
            heading: link.targetHeading ?? undefined,
          }),
        )
      }
      className="font-normal text-gray-500"
    >
      → {part}
    </Button>
  );
}

function Linked({ id, title }: { id: string; title: string }) {
  const [shown, setShown] = useState(PAGE);
  // One more than is shown says whether there are more. The shorter list stands until a longer one is there.
  const wanted = useQuery("doc.backlinks", { id, limit: shown + 1 });
  const before = useQuery("doc.backlinks", shown > PAGE ? { id, limit: shown - PAGE + 1 } : null);
  const backlinks = wanted.isLoading && shown > PAGE ? before : wanted;
  // One row per linking document, however many links it has.
  const sources = new Map<string, { id: string; title: string; links: Backlink[] }>();
  for (const link of backlinks.data) {
    const row = sources.get(link.source.id) ?? { ...link.source, links: [] };
    row.links.push(link);
    sources.set(link.source.id, row);
  }
  const rows = [...sources.values()];
  return (
    <Section title="Linked mentions" count={rows.length > shown ? `${shown}+` : rows.length}>
      {backlinks.error ? (
        <p className="px-1 text-xs text-red-600">Could not load backlinks.</p>
      ) : backlinks.isLoading && rows.length === 0 ? (
        <LoadingState />
      ) : rows.length === 0 ? (
        <p className="px-1 text-xs text-gray-400">No documents link here</p>
      ) : (
        <ul aria-label="Backlinks" className="flex flex-col gap-2">
          {rows.slice(0, shown).map((s) => (
            <li key={s.id} className="flex flex-col gap-0.5" data-testid="backlink">
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                <DocButton id={s.id} title={s.title} />
                {[
                  ...new Map(
                    s.links.map((l) => [`${l.targetBlockId}|${l.targetHeading}`, l]),
                  ).values(),
                ].map((l, i) => (
                  <PartBadge key={i} link={l} targetId={id} />
                ))}
              </div>
              {s.links.some((l) => l.sourceProperty) && (
                <span className="pl-1 text-xs text-gray-400">
                  in {s.links.find((l) => l.sourceProperty)!.sourceProperty}
                </span>
              )}
              <Context sourceId={s.id} title={title} />
            </li>
          ))}
        </ul>
      )}
      {rows.length > shown && (
        <Button size="xs" variant="ghost" onPress={() => setShown(shown + PAGE)}>
          Show more
        </Button>
      )}
    </Section>
  );
}

// Links the first plain mention in `sourceId` as one undoable operation.
export async function linkMention(app: AppApi, sourceId: string, title: string) {
  const rows = await app.backend.query("doc.get", { id: sourceId, includeBody: true });
  const markdown = rows[0]?.body?.markdown ?? "";
  const edit = mentionEdit(markdown, title);
  if (!edit) throw new Error("The mention is no longer there.");
  await app.backend.ops.doc.updateBody(
    {
      id: sourceId,
      edits: [edit],
      ...(rows[0]?.body ? { expectedVersion: rows[0].body.version } : {}),
    },
    { scope: app.historyScope(), label: `Link “${title}”` },
  );
}

function Unlinked({ id, title }: { id: string; title: string }) {
  const app = useApp();
  const workspace = useWorkspace();
  // The mentions being linked: each row waits for its own.
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const mentions = useQuery("doc.unlinkedMentions", {
    workspaceId: workspace.workspaceId,
    targetId: id,
    phrases: [title],
    limit: 50,
  });
  return (
    <Section title="Unlinked mentions" count={mentions.data.length}>
      {mentions.data.length === 0 ? (
        <p className="px-1 text-xs text-gray-400">
          {mentions.isLoading ? "Looking…" : "No unlinked mentions"}
        </p>
      ) : (
        <ul aria-label="Unlinked mentions" className="flex flex-col gap-2">
          {mentions.data.map((m) => (
            <li key={m.source.id} className="flex flex-col gap-0.5" data-testid="unlinked-mention">
              <div className="flex min-w-0 items-center gap-1">
                <DocButton id={m.source.id} title={m.source.title} />
                <span className="grow" />
                <Button
                  size="xs"
                  variant="secondary"
                  aria-label={`Link mention in ${m.source.title}`}
                  isDisabled={busy.has(m.source.id)}
                  onPress={() => {
                    if (busy.has(m.source.id)) return;
                    setBusy((ids) => new Set(ids).add(m.source.id));
                    void linkMention(app, m.source.id, title)
                      .catch((error: unknown) =>
                        app.notify({
                          title: "Could not link",
                          description: error instanceof Error ? error.message : String(error),
                          kind: "error",
                        }),
                      )
                      .finally(() =>
                        setBusy((ids) => {
                          const next = new Set(ids);
                          next.delete(m.source.id);
                          return next;
                        }),
                      );
                  }}
                >
                  Link
                </Button>
              </div>
              <div className="pl-1">
                <Snippet parts={partsOfMarked(m.snippet)} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function LinksPanel({ activeTab }: { activeTab: TabInfo | null }) {
  const id = docIdOf(activeTab?.path);
  const title = useQuerySelect(
    "doc.get",
    id ? { id } : null,
    (s) => s.data[0]?.document.title ?? null,
  );
  if (!id)
    return (
      <EmptyState
        illustration={<NoDocumentIllustration size="sm" />}
        title="No document open"
        description="Links to the open document show here."
      />
    );
  return (
    <div data-testid="links-panel">
      {title !== null && <Linked id={id} title={title} />}
      {title !== null && <Unlinked id={id} title={title} />}
    </div>
  );
}

export const backlinksPlugin = definePlugin({
  id: "backlinks",
  name: "Backlinks",
  description:
    "Linked mentions with context (and the heading or block they point at) and unlinked mentions " +
    "you can link in one click.",
  activate(ctx) {
    ctx.panels.register({ id: "links", title: "Links", order: 10, component: LinksPanel });
    ctx.commands.register({
      id: "backlinks.show",
      title: "Show backlinks",
      icon: <Link2Regular />,
      group: "View",
      run: ({ app }) => app.panels.show("links"),
    });
  },
});

export default backlinksPlugin;

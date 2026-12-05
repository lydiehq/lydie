// `![[note]]` (in an editor, a synced block: the page edited in place), `![[note#heading]]` and
// `![[note#^block]]` (read-only transclusion with an "open" affordance), `![[image.png]]` and
// `![[spec.pdf]]` (attachments, FileEmbed) inside the editor.
import {
  DocIcon,
  docPath,
  PageLink,
  useApp,
  useAttachmentNamed,
  useAttachmentUrl,
  useOps,
  useQuery,
} from "@lydie/plugin-api";
import type { EmbedHost, OpenMode } from "@lydie/plugin-api";
import { Button, buttonStyles, ExternalLinkRegular } from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

import { embedView } from "./embed-view.ts";
import { FileEmbed } from "./FileEmbed.tsx";
import { mayNameFile, surelyFile } from "./files.ts";
import { useResolved } from "./LinkCard.tsx";
import { MiniDoc } from "./MiniDoc.tsx";
import { createNoteFor, follow } from "./open.ts";
import { SelfEmbed, SyncedBlock } from "./SyncedBlock.tsx";
import { isExternalHref, isImageTarget, parseWikiTarget, sectionOf } from "./targets.ts";

function useAttachmentNamedUrl(filename: string): { url: string | null; missing: boolean } {
  const { attachment, isLoading } = useAttachmentNamed(filename || null);
  const url = useAttachmentUrl(attachment?.id ?? null);
  return { url: attachment ? url : null, missing: !isLoading && !attachment };
}

// How long a page's body may take to arrive before the embed says it could not load it.
const FETCH_WAIT_MS = 5000;

// Heights of the images shown so far: an attachment's URL is made asynchronously, and a page
// opened again keeps the room for it meanwhile.
const imageHeights = new Map<string, number>();

function ImageEmbed({ target }: { target: string }) {
  const external = isExternalHref(target);
  const local = useAttachmentNamedUrl(external ? "" : target);
  const src = external ? target : local.url;
  const height = imageHeights.get(target);
  if (!src) {
    if (!local.missing && height) return <div aria-busy="true" style={{ height }} />;
    return (
      <div className="rounded-md bg-gray-50 px-3 py-2 text-xs text-gray-500">
        {local.missing ? `Attachment not found: ${target}` : "Loading image…"}
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={target}
      className="max-h-[480px] max-w-full rounded-md"
      // Until it has loaded, the room it took last time.
      style={height ? { minHeight: height } : undefined}
      onLoad={(event) => {
        const img = event.currentTarget;
        img.style.minHeight = "";
        if (img.offsetHeight > 0) imageHeights.set(target, img.offsetHeight);
      }}
    />
  );
}

export function EmbedBlock({
  target,
  sourceId,
  host,
}: {
  target: string;
  sourceId?: string | null;
  host?: EmbedHost;
}) {
  const app = useApp();
  const link = parseWikiTarget(target);
  const image = isImageTarget(link.target);
  // A name that may be a file ("spec.pdf", also "Notes 1.2") is looked up among the workspace's
  // files first; it is a page only when no file has it and it is not surely a file name.
  const fileName = !image && mayNameFile(link.target) ? link.target : null;
  const file = useAttachmentNamed(fileName);
  const surely = fileName !== null && surelyFile(fileName);
  const asPage = !image && !(fileName && (file.attachment || file.isLoading || surely));
  const resolved = useResolved(asPage ? link.target : null, sourceId ?? null);
  if (image) return <ImageEmbed target={link.target} />;
  if (file.attachment) return <FileEmbed attachment={file.attachment} fragment={link.heading} />;
  if (fileName && file.isLoading) return <div className="h-10" aria-busy="true" />;
  if (surely)
    return (
      <div
        data-testid="file-embed"
        data-kind="missing"
        // A card of its own (no editor box around it), like the other file embeds.
        data-embed-card=""
        className="my-1 rounded-lg border border-gray-950/8 bg-gray-50/60 px-3 py-2 text-xs text-gray-500"
      >
        File not found: {link.target}
      </div>
    );
  const open = (mode: OpenMode) => void follow(app, link, sourceId ?? null, mode);
  const view = embedView(resolved, link, host);
  if (view === "self") return <SelfEmbed />;
  if (view === "synced" && resolved.state === "found" && host) {
    return <SyncedBlock id={resolved.id} target={target} host={host} onOpen={open} />;
  }
  return (
    <div
      data-testid="embed"
      className="my-1 flex flex-col rounded-lg border border-gray-950/8 bg-gray-50/60"
    >
      {resolved.state === "found" ? (
        <EmbeddedDoc id={resolved.id} heading={link.heading} blockId={link.blockId} onOpen={open} />
      ) : resolved.state === "missing" && resolved.elsewhere ? (
        <Unavailable id={resolved.elsewhere} />
      ) : resolved.state === "missing" ? (
        <div className="flex items-center gap-2 px-3 py-2 text-sm text-gray-500">
          <span className="grow">“{link.target}” does not exist yet.</span>
          <Button
            size="sm"
            variant="secondary"
            onPress={() =>
              void createNoteFor(app, link.target, sourceId ?? null).then((id) => app.openDoc(id))
            }
          >
            Create note
          </Button>
        </div>
      ) : (
        <div className="h-10" aria-busy="true" />
      )}
    </div>
  );
}

function EmbeddedDoc({
  id,
  heading,
  blockId,
  onOpen,
}: {
  id: string;
  heading: string | null;
  blockId: string | null;
  onOpen: (mode: OpenMode) => void;
}) {
  const app = useApp();
  const { data } = useQuery("doc.get", { id, includeBody: true });
  const entry = data[0];
  // Hosted, a page never opened on this device has no body here yet: fetched now, it is kept.
  const collab = app.services?.collab;
  const [tried, setTried] = useState<string | null>(null);
  const fetching =
    entry !== undefined && entry.body === null && collab?.prefetch !== undefined && tried !== id;
  useEffect(() => {
    if (!fetching) return;
    let live = true;
    const done = () => {
      if (live) setTried(id);
    };
    // A page the server does not have never resolves the fetch.
    const timer = setTimeout(done, FETCH_WAIT_MS);
    void Promise.resolve(collab?.prefetch?.(id)).then(done, done);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [fetching, collab, id]);
  if (!entry || fetching) return <div className="h-10" aria-busy="true" />;
  const unloaded = entry.body === null && collab?.prefetch !== undefined;
  const markdown = entry.body?.markdown ?? "";
  const content = app.editor.fromMarkdown(markdown).content;
  const section = sectionOf(content, app.editor.outline(markdown), { heading, blockId });
  const part = blockId ? `^${blockId}` : heading;
  return (
    <>
      <div className="flex items-center gap-1.5 px-3 pt-2 text-xs text-gray-500">
        <DocIcon properties={entry.document.properties} />
        <span className="truncate font-medium text-gray-700">{entry.document.title}</span>
        {part && <span className="truncate">› {part}</span>}
        <span className="grow" />
        <PageLink
          path={docPath(id, { heading: heading ?? undefined, blockId: blockId ?? undefined })}
          title={entry.document.title}
          aria-label={`Open ${entry.document.title}`}
          onOpen={onOpen}
          className={buttonStyles({ size: "sm", variant: "ghost" })}
        >
          <ExternalLinkRegular aria-hidden className="size-3.5" />
          Open
        </PageLink>
      </div>
      <div className="px-3 pb-2">
        {section.found ? (
          section.nodes.length ? (
            <MiniDoc nodes={section.nodes} limit={40} />
          ) : (
            <p className="py-1 text-xs text-gray-400">
              {unloaded ? "Could not load this page. Open it to see it." : "Empty note"}
            </p>
          )
        ) : (
          <p className="py-1 text-xs text-gray-500">
            {blockId ? "This block no longer exists." : "This heading no longer exists."}
          </p>
        )}
      </div>
    </>
  );
}

// The embed names a page that is not live here: in the trash (it can be restored), or one this
// person may not read (nothing about it is shown).
function Unavailable({ id }: { id: string }) {
  const ops = useOps();
  const { data, isLoading } = useQuery("doc.get", { id, includeBody: false });
  const trashed = data[0]?.document.deletedAt;
  if (isLoading) return <div className="h-10" aria-busy="true" />;
  return (
    <div
      data-testid="embed-unavailable"
      className="flex items-center gap-2 px-3 py-2 text-sm text-gray-500"
    >
      <span className="grow">
        {trashed ? "This content is in the trash." : "You do not have access to this content."}
      </span>
      {trashed && (
        <Button size="sm" variant="secondary" onPress={() => void ops.doc.restore({ id })}>
          Restore
        </Button>
      )}
    </div>
  );
}

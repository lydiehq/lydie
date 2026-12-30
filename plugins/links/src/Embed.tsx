// `![[note]]`, `![[note#heading]]`, `![[note#^block]]` (read-only transclusion with an "open"
// affordance), `![[image.png]]` and `![[spec.pdf]]` (attachments, FileEmbed) inside the editor.
import {
  DocIcon,
  docPath,
  PageLink,
  useApp,
  useAttachmentNamed,
  useAttachmentUrl,
  useImageUrl,
  useQuery,
} from "@lydie/plugin-api";
import type { OpenMode } from "@lydie/plugin-api";
import { readImageAlias, writeImageAlias } from "@lydie/plugin-api/editor";
import type { ImageAlign } from "@lydie/plugin-api/editor";
import { Button, buttonStyles } from "@lydie/plugin-api/ui";
import { useEffect, useRef } from "react";

import { FileEmbed } from "./FileEmbed.tsx";
import { mayNameFile, surelyFile } from "./files.ts";
import { imageResizeGrips } from "./image-resize.ts";
import { useResolved } from "./LinkCard.tsx";
import { MiniDoc } from "./MiniDoc.tsx";
import { createNoteFor, follow } from "./open.ts";
import {
  formatWikiTarget,
  isExternalHref,
  isImageTarget,
  parseWikiTarget,
  sectionOf,
} from "./targets.ts";

function useAttachmentNamedUrl(
  filename: string,
  sourceId: string | null,
): { url: string | null; missing: boolean } {
  const { attachment, isLoading } = useAttachmentNamed(filename || null, sourceId);
  const url = useAttachmentUrl(attachment?.id ?? null);
  return { url: attachment ? url : null, missing: !isLoading && !attachment };
}

// Heights of the images shown so far: an attachment's URL is made asynchronously, and a page
// opened again keeps the room for it meanwhile.
const imageHeights = new Map<string, number>();

function ImageEmbed({
  target,
  sourceId,
  align,
  width,
  onResize,
}: {
  target: string;
  sourceId: string | null;
  // From the embed's `|right|300`.
  align: ImageAlign | null;
  width: number | null;
  onResize?: (width: number | null) => void;
}) {
  const external = isExternalHref(target);
  const local = useAttachmentNamedUrl(external ? "" : target, sourceId);
  const remote = useImageUrl(external ? target : null);
  const src = external ? remote : local.url;
  const missing = !external && local.missing;
  const height = width === null ? imageHeights.get(target) : undefined;
  const frame = useRef<HTMLSpanElement>(null);
  const resize = useRef(onResize);
  useEffect(() => {
    resize.current = onResize;
  });
  const resizable = onResize !== undefined && src !== null;
  useEffect(() => {
    const element = frame.current;
    if (!element || !resizable) return;
    const grips = imageResizeGrips(
      element,
      () => element.querySelector("img"),
      (next) => resize.current?.(next),
    );
    return () => grips.remove();
  }, [resizable]);
  if (!src) {
    if (!missing && height) return <div aria-busy="true" style={{ height }} />;
    return (
      <div className="rounded-md bg-gray-50 px-3 py-2 text-xs text-gray-500">
        {missing ? `Attachment not found: ${target}` : "Loading image…"}
      </div>
    );
  }
  return (
    <span
      ref={frame}
      data-image-frame=""
      data-align={align === "center" || align === "right" ? align : undefined}
    >
      <img
        src={src}
        alt={target}
        className="rounded-md"
        // Until it has loaded, the room it took last time.
        style={{ width: width ?? undefined, minHeight: height }}
        onLoad={(event) => {
          const img = event.currentTarget;
          img.style.minHeight = "";
          if (width === null && img.offsetHeight > 0) imageHeights.set(target, img.offsetHeight);
        }}
      />
    </span>
  );
}

export function EmbedBlock({
  target,
  sourceId,
  onTargetChange,
}: {
  target: string;
  sourceId?: string | null;
  onTargetChange?: (target: string) => void;
}) {
  const app = useApp();
  const link = parseWikiTarget(target);
  const image = isImageTarget(link.target);
  // A name that may be a file ("spec.pdf", also "Notes 1.2") is looked up among the workspace's
  // files first; it is a page only when no file has it and it is not surely a file name.
  const fileName = !image && mayNameFile(link.target) ? link.target : null;
  const file = useAttachmentNamed(fileName, sourceId ?? null);
  const surely = fileName !== null && surelyFile(fileName);
  const asPage = !image && !(fileName && (file.attachment || file.isLoading || surely));
  const resolved = useResolved(asPage ? link.target : null, sourceId ?? null);
  if (image) {
    const options = readImageAlias(link.alias);
    return (
      <ImageEmbed
        target={link.target}
        sourceId={sourceId ?? null}
        align={options.align}
        width={options.width}
        onResize={
          onTargetChange &&
          ((width) => {
            const alias = writeImageAlias({ ...options, width });
            onTargetChange(`${formatWikiTarget(link)}${alias === null ? "" : `|${alias}`}`);
          })
        }
      />
    );
  }
  if (file.attachment)
    return (
      <FileEmbed
        attachment={file.attachment}
        fragment={link.heading}
        onFragmentChange={
          onTargetChange &&
          ((fragment) =>
            onTargetChange(
              `${formatWikiTarget({ target: link.target, heading: fragment, blockId: null })}${link.alias ? `|${link.alias}` : ""}`,
            ))
        }
      />
    );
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
  return (
    <div
      data-testid="embed"
      className="my-1 flex flex-col rounded-lg border border-gray-950/8 bg-gray-50/60"
    >
      {resolved.state === "found" ? (
        <EmbeddedDoc
          id={resolved.id}
          heading={link.heading}
          blockId={link.blockId}
          onOpen={(mode) => void follow(app, link, sourceId ?? null, mode)}
        />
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
  if (!entry) return <div className="h-10" aria-busy="true" />;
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
          Open
        </PageLink>
      </div>
      <div className="px-3 pb-2">
        {section.found ? (
          section.nodes.length ? (
            <MiniDoc nodes={section.nodes} limit={40} />
          ) : (
            <p className="py-1 text-xs text-gray-400">Empty note</p>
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

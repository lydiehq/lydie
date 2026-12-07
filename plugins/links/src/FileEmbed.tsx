// `![[spec.pdf]]` and other attachments that are not images: a PDF in a viewer, audio and video
// in the browser's players, anything else as a card. Each has the same header: what the file is,
// its size, and a download link.
import { useAttachmentBytes, useAttachmentUrl } from "@lydie/plugin-api";
import type { Attachment } from "@lydie/plugin-api";
import {
  Button,
  buttonStyles,
  FileRegular,
  pageFromFragment,
  PdfViewer,
} from "@lydie/plugin-api/ui";

import { fileKind, fileTypeLabel, formatFileSize } from "./files.ts";
import type { FileKind } from "./files.ts";

export function FileEmbed({
  attachment,
  fragment,
}: {
  attachment: Attachment;
  // What follows `#` in the embed: `page=3` opens a PDF at that page.
  fragment: string | null;
}) {
  const kind = fileKind(attachment.contentType, attachment.filename);
  const url = useAttachmentUrl(attachment.id);
  return (
    // `data-embed-card`: the editor draws no box around it; the embed is a card of its own.
    <div
      data-testid="file-embed"
      data-kind={kind}
      data-embed-card=""
      className="my-1 flex flex-col overflow-hidden rounded-lg border border-gray-950/8 bg-gray-50/60"
    >
      <FileHeader attachment={attachment} url={url} />
      <FileBody kind={kind} attachment={attachment} url={url} fragment={fragment} />
    </div>
  );
}

export function FileHeader({ attachment, url }: { attachment: Attachment; url: string | null }) {
  return (
    <div className="flex items-center gap-2 px-3 py-2 text-sm">
      <FileRegular aria-hidden className="size-4 shrink-0 text-gray-500" />
      <span className="min-w-0 truncate font-medium text-gray-800">{attachment.filename}</span>
      <span className="shrink-0 text-xs text-gray-500">
        {fileTypeLabel(attachment.contentType, attachment.filename)} ·{" "}
        {formatFileSize(attachment.size)}
      </span>
      <span className="grow" />
      {url && (
        <a
          href={url}
          download={attachment.filename}
          className={buttonStyles({ size: "sm", variant: "ghost" })}
        >
          Download
        </a>
      )}
    </div>
  );
}

function FileBody({
  kind,
  attachment,
  url,
  fragment,
}: {
  kind: FileKind;
  attachment: Attachment;
  url: string | null;
  fragment: string | null;
}) {
  if (kind === "pdf") return <PdfBody attachment={attachment} fragment={fragment} />;
  if (kind === "audio")
    return url ? (
      // oxlint-disable-next-line jsx-a11y/media-has-caption -- people's own recordings have none
      <audio controls preload="metadata" src={url} className="w-full px-3 pb-3" />
    ) : null;
  if (kind === "video")
    return url ? (
      // oxlint-disable-next-line jsx-a11y/media-has-caption -- people's own recordings have none
      <video controls preload="metadata" src={url} className="max-h-[480px] w-full bg-black" />
    ) : null;
  return null;
}

export function PdfBody({
  attachment,
  fragment,
  fill,
}: {
  attachment: Attachment;
  fragment: string | null;
  // The file's own page: the viewer takes the height there is.
  fill?: boolean;
}) {
  const { bytes, retry } = useAttachmentBytes(attachment.id);
  if (bytes === undefined) return <div aria-busy="true" className="h-40 bg-gray-950/4" />;
  if (!bytes)
    return (
      <div className="flex items-center gap-2 px-3 pb-3 text-xs text-gray-500">
        <span className="grow">
          This file is not on this device yet. It shows once it has synced.
        </span>
        <Button size="sm" variant="secondary" onPress={retry}>
          Try again
        </Button>
      </div>
    );
  return (
    <PdfViewer
      data={bytes}
      label={attachment.filename}
      initialPage={pageFromFragment(fragment)}
      {...(fill ? { fill: true } : {})}
    />
  );
}

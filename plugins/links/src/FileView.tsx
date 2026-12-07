// A file on its own page ("/file/<id>", "/file/<id>/<page>"): what a search hit inside a PDF
// opens, at the page that matched.
import {
  docPath,
  PageLink,
  parseFilePath,
  useAttachment,
  useAttachmentUrl,
  useQuerySelect,
} from "@lydie/plugin-api";
import type { Attachment, ViewProps } from "@lydie/plugin-api";
import { EmptyState, focusRingInsetClass } from "@lydie/plugin-api/ui";

import { FileHeader, PdfBody } from "./FileEmbed.tsx";
import { fileKind } from "./files.ts";
import { isImageTarget } from "./targets.ts";

export function FileTabTitle({ path }: { path: string }) {
  const { attachment } = useAttachment(parseFilePath(path)?.id ?? null);
  return <span className="truncate">{attachment?.filename ?? "File"}</span>;
}

export function FileView({ tab }: ViewProps) {
  const target = parseFilePath(tab.path);
  const { attachment, isLoading } = useAttachment(target?.id ?? null);
  if (isLoading) return <div aria-busy="true" className="grow" />;
  if (!attachment)
    return (
      <EmptyState
        title="File not found"
        description="It may have been deleted, or belong to another workspace."
      />
    );
  return (
    <div data-testid="file-view" className="flex min-h-0 grow flex-col">
      <Header attachment={attachment} />
      <Body attachment={attachment} page={target?.page ?? null} />
    </div>
  );
}

function Header({ attachment }: { attachment: Attachment }) {
  const url = useAttachmentUrl(attachment.id);
  const page = useQuerySelect(
    "doc.get",
    attachment.documentId ? { id: attachment.documentId } : null,
    (state) => {
      const document = state.data[0]?.document;
      return document && !document.deletedAt ? document.title || "Untitled" : null;
    },
  );
  return (
    <div className="border-b border-gray-950/8">
      <FileHeader attachment={attachment} url={url} />
      {attachment.documentId && page !== null && (
        <p className="px-3 pb-2 text-xs text-gray-500">
          In{" "}
          <PageLink
            path={docPath(attachment.documentId)}
            title={page}
            className={`rounded font-medium text-gray-700 underline-offset-2 hover:underline ${focusRingInsetClass}`}
          >
            {page}
          </PageLink>
        </p>
      )}
    </div>
  );
}

function Body({ attachment, page }: { attachment: Attachment; page: number | null }) {
  const kind = fileKind(attachment.contentType, attachment.filename);
  const image = attachment.contentType.startsWith("image/") || isImageTarget(attachment.filename);
  const url = useAttachmentUrl(kind === "pdf" ? null : attachment.id);
  if (kind === "pdf")
    return <PdfBody attachment={attachment} fragment={page ? `page=${page}` : null} fill />;
  if (!url) return <div aria-busy="true" className="grow" />;
  if (image)
    return (
      <div className="flex min-h-0 grow items-start justify-center overflow-auto p-6">
        <img src={url} alt={attachment.filename} className="max-w-full rounded-md" />
      </div>
    );
  if (kind === "audio")
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- people's own recordings have none
    return <audio controls preload="metadata" src={url} className="w-full p-3" />;
  if (kind === "video")
    return (
      // oxlint-disable-next-line jsx-a11y/media-has-caption -- people's own recordings have none
      <video controls preload="metadata" src={url} className="max-h-full w-full bg-black" />
    );
  return null;
}

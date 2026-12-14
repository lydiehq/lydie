// Images as covers: a file from this computer (kept as an attachment) or a link.
import {
  type AppApi,
  attachmentRefusal,
  type BackendAttachments,
  contentTypeOfFile,
  describeSkippedFiles,
  loadImageUrl,
} from "@lydie/plugin-api";

// What browsers draw. Not HEIC: only Safari does.
const SHOWN = /^image\/(png|jpeg|gif|webp|avif|svg\+xml|bmp)$/;
export const IMAGE_ACCEPT = "image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml";

// How long a linked image may take before it counts as missing.
const LINK_TIMEOUT = 15_000;

export function pickImage(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = IMAGE_ACCEPT;
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null));
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

// Why a file cannot be a cover, for the person; null when it can.
export function coverFileProblem(
  file: { name: string; type: string },
  hosted: boolean,
): string | null {
  const contentType = contentTypeOfFile(file.name, file.type);
  if (!SHOWN.test(contentType)) return "Choose a PNG, JPEG, GIF, WebP or AVIF image.";
  return attachmentRefusal({ name: file.name, contentType }, { hosted, importing: false })
    ? describeSkippedFiles([file.name])
    : null;
}

// Adds the file to the page's attachments and returns the cover's value: its file name, made
// unique, since a cover is found by name ("image.png" is what every screenshot is called).
export async function uploadCover(app: AppApi, docId: string, file: File): Promise<string> {
  const { workspaceId } = app.workspace;
  const [{ uniqueFileName }, existing, buffer] = await Promise.all([
    import("@lydie/plugin-api/import"),
    app.backend.query("attachment.list", { workspaceId }),
    file.arrayBuffer(),
  ]);
  const taken = new Set(existing.map((a) => a.filename.normalize("NFC").toLowerCase()));
  const attachment = await app.backend.attachments.add(
    {
      workspaceId,
      documentId: docId,
      filename: uniqueFileName(file.name, taken),
      contentType: contentTypeOfFile(file.name, file.type),
      data: new Uint8Array(buffer),
    },
    { scope: app.historyScope(), label: "Upload cover" },
  );
  return attachment.filename;
}

// What was typed as a link to an image: https is assumed when no scheme is given, and required
// (the app's pages may not load http images). null when it is no such link.
export function coverLink(text: string): string | null {
  const value = text.trim();
  if (!value || /\s/.test(value)) return null;
  const url = URL.parse(/^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}`);
  return url?.protocol === "https:" && url.hostname.includes(".") ? url.href : null;
}

// Whether the link shows as an image here: pages, missing files and sites that refuse do not.
export function isImageLink(
  url: string,
  attachments: Pick<BackendAttachments, "url" | "remoteImageUrl">,
): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    const done = (shown: boolean) => {
      clearTimeout(timer);
      image.onload = image.onerror = null;
      resolve(shown);
    };
    const timer = setTimeout(() => done(false), LINK_TIMEOUT);
    image.onload = () => done(true);
    image.onerror = () => done(false);
    loadImageUrl(attachments, url, (src) => {
      if (src) image.src = src;
      else done(false);
    });
  });
}

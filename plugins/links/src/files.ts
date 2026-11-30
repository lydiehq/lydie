// Embeds of attachments other than images (`![[spec.pdf]]`): which targets name a file, and how a
// file is shown. Notion's rule: the type decides (a viewer for PDFs, players for audio and video,
// a card for anything else).

export type FileKind = "pdf" | "audio" | "video" | "file";

// Extensions that are never page titles: a missing file with one of these says so instead of
// offering to create a note.
const FILE_EXTENSIONS = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "odt",
  "ods",
  "odp",
  "rtf",
  "csv",
  "tsv",
  "txt",
  "json",
  "xml",
  "zip",
  "gz",
  "tar",
  "7z",
  "mp3",
  "m4a",
  "wav",
  "ogg",
  "oga",
  "flac",
  "aac",
  "opus",
  "mp4",
  "m4v",
  "mov",
  "webm",
  "mkv",
  "avi",
  "heic",
  "tif",
  "tiff",
  "epub",
  "numbers",
  "sqlite",
]);

// Notes and bases are pages, whatever their names end in.
const PAGE_EXTENSIONS = new Set(["md", "base"]);

// The extension of the file a target names ("Folder/spec.PDF" → "pdf"), or null for a page name.
export function fileExtension(target: string): string | null {
  const name = target.split("/").pop() ?? target;
  const match = name.match(/\.([a-z0-9]+)$/i);
  if (!match) return null;
  const extension = match[1]!.toLowerCase();
  return PAGE_EXTENSIONS.has(extension) ? null : extension;
}

// A target that may name an attachment: worth looking up among the workspace's files before it
// is resolved as a page ("Notes 1.2" may be either; "spec.pdf" is a file even when it is missing).
export function mayNameFile(target: string): boolean {
  return fileExtension(target) !== null;
}

export function surelyFile(target: string): boolean {
  const extension = fileExtension(target);
  return extension !== null && FILE_EXTENSIONS.has(extension);
}

const AUDIO = new Set(["mp3", "m4a", "wav", "ogg", "oga", "flac", "aac", "opus"]);
const VIDEO = new Set(["mp4", "m4v", "mov", "webm"]);

// How a file is shown. The content type decides; the name helps when the type is generic
// (`application/octet-stream` from a browser that did not know it).
export function fileKind(contentType: string, filename: string): FileKind {
  const type = contentType.toLowerCase().split(";")[0]!.trim();
  const extension = fileExtension(filename) ?? "";
  if (type === "application/pdf" || (isGeneric(type) && extension === "pdf")) return "pdf";
  if (type.startsWith("audio/") || (isGeneric(type) && AUDIO.has(extension))) return "audio";
  if (type.startsWith("video/") || (isGeneric(type) && VIDEO.has(extension))) return "video";
  return "file";
}

function isGeneric(type: string) {
  return type === "" || type === "application/octet-stream";
}

// "12 KB", "3.4 MB": the size on a file's card.
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

// What kind of file it is, for the card ("PDF", "DOCX", "Audio").
export function fileTypeLabel(contentType: string, filename: string): string {
  const extension = fileExtension(filename);
  if (extension) return extension.toUpperCase();
  const kind = fileKind(contentType, filename);
  return kind === "audio" ? "Audio" : kind === "video" ? "Video" : "File";
}

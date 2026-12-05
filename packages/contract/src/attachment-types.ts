// Which files can be attachments. The hosted core accepts only the content types below
// (`attachment.prepareUpload` and `attachment.create` refuse others); a folder or this-browser
// workspace keeps any file. Clients check before uploading, so a picked folder's odd files are
// skipped once, by name, instead of failing one by one on the server.

// Content types a hosted workspace accepts, after `normaliseContentType`. SVG is left out on
// purpose: it can carry script, and attachments are served from the API's origin.
export const ATTACHMENT_CONTENT_TYPES: readonly RegExp[] = [
  /^image\/(png|jpeg|gif|webp|avif|heic)$/,
  /^application\/pdf$/,
  /^text\/(plain|markdown|csv)$/,
  /^application\/(json|zip)$/,
  /^audio\/(mpeg|mp4|ogg|wav|webm)$/,
  /^video\/(mp4|webm|quicktime)$/,
  /^application\/vnd\.openxmlformats-officedocument\.[a-z.]+$/,
  /^application\/(msword|vnd\.ms-excel|vnd\.ms-powerpoint)$/,
];

const UNKNOWN_TYPE = "application/octet-stream";

// "Image/PNG; charset=x" → "image/png".
export function normaliseContentType(contentType: string): string {
  return contentType.toLowerCase().split(";")[0]!.trim();
}

export function isAttachableContentType(contentType: string): boolean {
  const type = normaliseContentType(contentType);
  return ATTACHMENT_CONTENT_TYPES.some((pattern) => pattern.test(type));
}

// By extension, for files whose type the browser or a zip does not say. Browsers leave `File.type`
// empty for many (Firefox on Windows for .heic, .md and others the system has no type for).
const BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  wav: "audio/wav",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

// The extension, also when the query of the address a file was saved from follows it: "a.jpg?v=4",
// "a.jpg%3Fv%3D4", or with the percent signs lost on the way, "a.jpg3Fv3D4".
function extensionOf(name: string): string {
  const plain = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (Object.hasOwn(BY_EXTENSION, plain)) return plain;
  const queried = /\.([a-z0-9]+?)(?:\?|#|%3f|%23|3f)[^.]*$/i.exec(name)?.[1]?.toLowerCase();
  return queried && Object.hasOwn(BY_EXTENSION, queried) ? queried : plain;
}
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

// The content type of a file: what the browser says, else what its extension says, else
// "application/octet-stream".
export function contentTypeOfFile(name: string, declared?: string | null): string {
  const type = declared ? normaliseContentType(declared) : "";
  if (type && type !== UNKNOWN_TYPE) return type;
  const ext = extensionOf(baseName(name));
  return Object.hasOwn(BY_EXTENSION, ext) ? BY_EXTENSION[ext]! : UNKNOWN_TYPE;
}

// Files the system keeps beside a person's own (thumbnails, folder settings, Office's lock files):
// never theirs to import, so left out without a word, as hidden files are.
const SYSTEM_FILES = new Set(["desktop.ini", "thumbs.db", "ehthumbs.db", "ehthumbs_vista.db"]);

export function isSystemFile(path: string): boolean {
  const name = baseName(path).toLowerCase();
  return SYSTEM_FILES.has(name) || name.startsWith("~$") || name === "icon\r";
}

// Shortcuts, programs and scripts: not imported into any workspace (they would not open from
// it, and a folder workspace would hand them back to the system to run).
const NOT_IMPORTED = new Set([
  "lnk",
  "url",
  "webloc",
  "pif",
  "exe",
  "msi",
  "msp",
  "com",
  "scr",
  "dll",
  "sys",
  "cpl",
  "bat",
  "cmd",
  "ps1",
  "psm1",
  "psd1",
  "vbs",
  "vbe",
  "jse",
  "wsf",
  "wsh",
  "hta",
  "reg",
  "inf",
  "appref-ms",
]);

export type AttachmentRefusal =
  // OS junk: skip silently.
  | "system"
  // A shortcut, program or script.
  | "not-imported"
  // A content type the hosted core refuses.
  | "type";

// Why a file is not added, or null when it is. `hosted`: the workspace is a cloud one, whose core
// accepts only `ATTACHMENT_CONTENT_TYPES`. `importing`: one of many files picked for an import (or
// a dropped folder), where shortcuts and programs are left out; a single file someone picked to
// attach in a folder workspace is theirs to keep.
export function attachmentRefusal(
  file: { name: string; contentType: string },
  options: { hosted: boolean; importing: boolean },
): AttachmentRefusal | null {
  if (options.importing && isSystemFile(file.name)) return "system";
  if (options.importing && NOT_IMPORTED.has(extensionOf(baseName(file.name))))
    return "not-imported";
  if (options.hosted && !isAttachableContentType(file.contentType)) return "type";
  return null;
}

// One line naming what was skipped: "Skipped 2 files Lydie can't attach: a.lnk, b.ps1".
export function describeSkippedFiles(names: readonly string[], shown = 3): string | null {
  if (!names.length) return null;
  const listed = names.slice(0, shown).join(", ");
  const more = names.length > shown ? ` and ${names.length - shown} more` : "";
  const what = names.length === 1 ? "1 file" : `${names.length} files`;
  return `Skipped ${what} Lydie can't attach: ${listed}${more}`;
}

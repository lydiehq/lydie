// Which file `![[name]]` on page `documentId` means, among `candidates` (the attachments of that
// name, in the order to prefer them, newest first): the page's own, else a workspace file, else
// another page's. File names are not unique: two pages can each have their own `image.png`.
export function attachmentForPage<T extends { documentId: string | null }>(
  candidates: readonly T[],
  documentId: string | null,
): T | undefined {
  return (
    (documentId === null ? undefined : candidates.find((a) => a.documentId === documentId)) ??
    candidates.find((a) => a.documentId === null) ??
    candidates[0]
  );
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

// The key attachments are looked up by: a file name, whatever folder an address or a row names
// (in a folder's workspace a row is called by its path when two files share a name).
export const attachmentNameKey = (path: string) => baseName(path).normalize("NFC").toLowerCase();

// Which of `candidates` (the attachments `target`'s file name has) an address means on page
// `documentId`: the one at the path it names, else as `attachmentForPage`.
export function attachmentAt<T extends { documentId: string | null; filename: string }>(
  candidates: readonly T[],
  target: string,
  documentId: string | null,
): T | undefined {
  const path = target
    .replace(/^(?:\.{0,2}\/)+/, "")
    .normalize("NFC")
    .toLowerCase();
  const at = path.includes("/")
    ? candidates.find((a) => `/${a.filename.normalize("NFC").toLowerCase()}`.endsWith(`/${path}`))
    : undefined;
  return at ?? attachmentForPage(candidates, documentId);
}

// The file a Markdown link or image names in the workspace, or null for an address elsewhere.
export function relativeFileOf(href: string): string | null {
  const path = href.trim().split(/[?#]/)[0]!;
  if (!path || path.startsWith("//") || /^[a-z][a-z\d+.-]*:/i.test(path)) return null;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

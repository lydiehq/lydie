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

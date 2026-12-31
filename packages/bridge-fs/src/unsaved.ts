// Pages the database holds and the folder would not take, and why, for the person to read.
import { isStorageFull, plainStorageError } from "@lydie/contract";

export type Unsaved = { ids: readonly string[]; reason: string };

// The disk was taken out, or the folder moved or deleted as a whole.
export const FOLDER_GONE = new Error("The folder cannot be reached. Is its disk connected?");

const GONE = new Set(["ENOENT", "ENOTDIR", "ENXIO", "ENODEV", "EIO", "ESTALE", "ENOTCONN"]);
const REFUSED = new Set(["EACCES", "EPERM", "EROFS", "EBUSY", "ETXTBSY"]);
// What a browser's folder says (DOMException names).
const REFUSED_NAMES = new Set(["NotAllowedError", "NoModificationAllowedError"]);

export function whyUnsaved(error: unknown): string {
  if (isStorageFull(error)) return (plainStorageError(error) as Error).message;
  if (!(error instanceof Error)) return String(error);
  const code = String((error as { code?: unknown }).code);
  if (REFUSED.has(code) || REFUSED_NAMES.has(error.name)) {
    return "The folder does not let Lydie write to it, or another program is holding the file.";
  }
  return GONE.has(code) ? FOLDER_GONE.message : error.message;
}

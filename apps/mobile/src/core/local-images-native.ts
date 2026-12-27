import { Directory, File, Paths } from "expo-file-system";

import type { ImageFiles } from "./local-images";

const KEY = /^[0-9a-f]{64}$/;

// Attachment bytes as files in the app's documents, which the system backs up with the database:
// `attachments/<ab>/<sha256>`, as the desktop app's cache.
export function createImageFiles(
  root = new Directory(Paths.document, "attachments"),
): ImageFiles & Required<Pick<ImageFiles, "list">> {
  const fileOf = (key: string) => {
    if (!KEY.test(key)) throw new Error(`Invalid attachment key "${key}"`);
    return new File(root, key.slice(0, 2), key);
  };
  return {
    async put(key, data) {
      const file = fileOf(key);
      file.parentDirectory.create({ intermediates: true, idempotent: true });
      // Moved into place whole: a file under its key is taken as complete from then on.
      const part = new File(file.parentDirectory, `${key}.part`);
      part.write(data);
      part.moveSync(file, { overwrite: true });
    },
    async get(key) {
      const file = fileOf(key);
      return file.exists ? file.bytes() : null;
    },
    async delete(key) {
      const file = fileOf(key);
      if (file.exists) file.delete();
    },
    has: async (key) => fileOf(key).exists,
    urlOf: (key) => fileOf(key).uri,
    async list() {
      if (!root.exists) return [];
      return root
        .list()
        .flatMap((folder) => (folder instanceof Directory ? folder.list() : []))
        .flatMap((file) =>
          file instanceof File && KEY.test(file.name)
            ? [{ key: file.name, modifiedAt: file.modificationTime ?? 0 }]
            : [],
        );
    },
  };
}

// An account's photos on their way to the server. Apart from this phone's own, so that signing out
// can remove them.
export const accountImages = (userId: string) =>
  new Directory(Paths.document, "account-attachments", userId);

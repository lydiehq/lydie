// Putting photos into a page, free of React Native.
import type { HostedPhotos } from "./hosted-photos.ts";
import type { LocalImages, NewImage, PhotoStore } from "./local-images.ts";

// The switch of the whole feature: no phone has run the native parts yet.
export const PHOTOS_ON: boolean = false;

export type PhotoSource = "library" | "camera" | "scan" | "clipboard";

// A file the system gave. `name` as the photo library has it, when it says.
export type PickedPhoto = { uri: string; name?: string | null };

const pad = (value: number) => String(value).padStart(2, "0");

// The extension follows from what the bytes are (`createPhotoStore`).
export function photoName(picked: PickedPhoto, source: PhotoSource, now: Date): string {
  const name = picked.name?.trim();
  if (name) return name;
  if (source === "clipboard") return "image";
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return `${source === "scan" ? "Scan" : "Photo"} ${day}`;
}

// Where the open workspace keeps photos, or null when it cannot take any from here.
export function photosOf(core: {
  images: LocalImages | null;
  hosted: { workspaceId: string; photos?: HostedPhotos } | null;
}): PhotoStore | null {
  return core.images?.photos ?? core.hosted?.photos ?? null;
}

export type AddedPhotos = {
  added: number;
  failed: number;
  // Why the first that failed did.
  error: unknown;
  // They were ready and the page no longer took them.
  lost: boolean;
};

export async function addPhotos(options: {
  picked: readonly PickedPhoto[];
  documentId: string;
  store: PhotoStore;
  read(picked: PickedPhoto): Promise<Omit<NewImage, "documentId">>;
  // Embeds the files in the page, all in one step. False when it could not.
  insert(filenames: string[]): Promise<boolean>;
}): Promise<AddedPhotos> {
  const { picked, documentId, store, read, insert } = options;
  const stored: { id: string; filename: string }[] = [];
  let failed = 0;
  let error: unknown = null;
  // One after another: decoded, a photo takes tens of megabytes.
  for (const photo of picked) {
    try {
      stored.push(await store.add({ ...(await read(photo)), documentId }));
    } catch (reason) {
      if (failed++ === 0) error = reason;
    }
  }
  if (stored.length === 0) return { added: 0, failed, error, lost: false };
  const inserted = await insert(stored.map(({ filename }) => filename)).catch(() => false);
  if (!inserted) for (const { id } of stored) await store.remove(id).catch(() => {});
  return { added: inserted ? stored.length : 0, failed, error, lost: !inserted };
}

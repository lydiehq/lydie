// Saving a clip to the chosen destination, with its images copied there first: a cloud workspace
// through its API (`connections.ts`), a folder through the desktop app (`native/client.ts`).
import { docUrlSegment } from "@lydie/contract";

import type { Clip } from "./clip/build.ts";
import type { CaptureOptions } from "./connection.ts";
import { collectionName, landedIn } from "./connection.ts";
import type { Connection } from "./connections.ts";
import { rememberLast, saveClip } from "./connections.ts";
import type { Destination } from "./destinations.ts";
import { copyImages, copyImagesTo } from "./images.ts";
import type { CopyOptions } from "./images.ts";
import { folderImageStore, nativeCapture, nativeClient } from "./native/client.ts";

export type Saved = {
  // "Inbox in Studio", after "Saved to".
  where: string;
  // The page in the web app, when the workspace's address is known.
  link: string | null;
  // Set for a folder: "Open in Lydie" brings its window forward.
  folderId?: string;
};

export type ImageCopy = Omit<CopyOptions, "fetcher">;

function savedLink(connection: Connection, documentId: string, title: string): string | null {
  const base = connection.workspace.url;
  return base ? `${base.replace(/\/$/, "")}/${docUrlSegment(documentId, title)}` : null;
}

export async function saveTo(
  destination: Destination,
  clip: Clip,
  images: ImageCopy,
  options: CaptureOptions = {},
): Promise<Saved> {
  if (destination.kind === "cloud") {
    const { connection } = destination;
    const output = await saveClip(connection, clip, undefined, {
      ...options,
      prepare: (target, ready) => copyImages(target, ready, images),
    });
    return {
      where: `${landedIn(output)} in ${destination.name}`,
      link: savedLink(connection, output.documentId, clip.title),
    };
  }
  const client = nativeClient();
  const { folder } = destination;
  // Before the images, so starting Lydie doesn't use up their time.
  await client.ready();
  const ready = await copyImagesTo(folderImageStore(folder.id, client), clip, images);
  const saved = await client.capture(folder.id, nativeCapture(ready, options.pageId));
  await rememberLast(destination.id);
  return {
    where: `${collectionName(saved.inbox)} in ${saved.folder.name}`,
    link: null,
    folderId: folder.id,
  };
}

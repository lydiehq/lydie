// Images in a page of the workspace on this phone: where one loads from, and adding one. As in the
// other apps, an attachment row names the file and its bytes are kept under their SHA-256.
import {
  attachmentForPage,
  attachmentIdIn,
  contentTypeOfFile,
  isLydieError,
  isUuid,
  LydieError,
} from "@lydie/contract";
import type { Attachment } from "@lydie/contract";
import { addAttachment } from "@lydie/runtime";
import type { Blob } from "@lydie/runtime";
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";

import type { ImageAnswer, ImageRequest } from "./hosted-images.ts";
import type { LocalWorkspace } from "./local-workspace.ts";

export type ImageFiles = Blob & {
  has(key: string): Promise<boolean>;
  // The file's address now. Not to be kept: iOS moves the app's folder when it updates.
  urlOf(key: string): string;
};

export type NewImage = {
  documentId: string;
  name: string;
  contentType?: string | null;
  data: Uint8Array;
};

// Files for embeds in a page's text, which find them by name.
export type PhotoStore = {
  add(image: NewImage): Promise<Attachment>;
  // One that did not get into the page after all: nothing of it stays.
  remove(id: string): Promise<void>;
};

export type LocalImages = {
  resolve: (request: Pick<ImageRequest, "documentId" | "src">) => Promise<ImageAnswer>;
  // Returns the Markdown that shows the image.
  add(image: NewImage): Promise<string>;
  photos: PhotoStore;
};

// What every Lydie app draws. Not HEIC, which only Apple's systems do: ask the photo library for a
// compatible copy.
const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
};

const keyOf = (name: string) => name.normalize("NFC").toLowerCase();

// An embed is an image by its name, so the name says what the bytes are: the library calls a photo
// it converted to JPEG "IMG_1.HEIC" still.
function nameFor(original: string, contentType: string): string {
  // Characters that end an embed's target or cannot be in a file's name, as on the web.
  const name = original
    .replace(/[[\]|#^\\/:*?"<>]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  const says = contentTypeOfFile(name);
  if (says === contentType) return name;
  const stem = says === "application/octet-stream" ? name : name.slice(0, name.lastIndexOf("."));
  return `${stem || "image"}.${EXTENSIONS[contentType]}`;
}

function unusedName(name: string, taken: ReadonlySet<string>): string {
  const dot = name.lastIndexOf(".");
  let candidate = name;
  for (let n = 2; taken.has(keyOf(candidate)); n++)
    candidate = `${name.slice(0, dot)} ${n}${name.slice(dot)}`;
  return candidate;
}

// The file names an address may mean: a Markdown image's is often percent-encoded, and an embed's
// can be followed by its place and width (`photo.png|right|300`).
function fileNames(src: string): string[] {
  const name = src.split(/[|#]/)[0]!.trim().split("/").pop()!;
  try {
    return [...new Set([name, decodeURIComponent(name)])].map(keyOf);
  } catch {
    return [keyOf(name)];
  }
}

// The attachment an image's `src` or an embed's target means on this page.
export async function findAttachment(
  { store, runtime, workspaceId }: LocalWorkspace,
  documentId: string,
  src: string,
): Promise<Attachment | null> {
  const id = isUuid(src as unknown) ? src : attachmentIdIn(src);
  if (id) {
    try {
      return await runtime.ops.attachment.get({ id });
    } catch (error) {
      if (isLydieError(error) && error.code === "not_found") return null;
      throw error;
    }
  }
  return findNamed(store, workspaceId, documentId, src);
}

type NamedStore = Pick<Store, "query" | "db">;

// The files of a workspace by name. A page asks for each of its images by itself, and reading every
// attachment for each took a second where there are ten thousand.
type Names = { at: number; byName: Promise<Map<string, Attachment[]>> };
const namesOf = new WeakMap<NamedStore, Map<string, Names>>();
let moment = 0;

function readNames(store: NamedStore, workspaceId: string): Names {
  let known = namesOf.get(store);
  if (!known) {
    const made = (known = new Map());
    namesOf.set(store, made);
    store.db.onChange({ onChange: () => made.clear() }, { tables: ["attachments"], throttleMs: 0 });
  }
  const names: Names = {
    at: ++moment,
    byName: store.query(queries.attachments(workspaceId)).then((all) => {
      const byName = new Map<string, Attachment[]>();
      for (const attachment of all) {
        const name = keyOf(attachment.filename);
        const same = byName.get(name);
        if (same) same.push(attachment);
        else byName.set(name, [attachment]);
      }
      return byName;
    }),
  };
  known.set(workspaceId, names);
  names.byName.catch(() => {
    if (known.get(workspaceId) === names) known.delete(workspaceId);
  });
  return names;
}

export async function findNamed(
  store: NamedStore,
  workspaceId: string,
  documentId: string,
  src: string,
): Promise<Attachment | null> {
  const asked = ++moment;
  const known = () => namesOf.get(store)?.get(workspaceId);
  const find = async ({ byName }: Names) => {
    const all = await byName;
    for (const name of fileNames(src)) {
      const found = attachmentForPage(all.get(name) ?? [], documentId);
      if (found) return found;
    }
    return null;
  };
  const names = known() ?? readNames(store, workspaceId);
  const found = await find(names);
  if (found?.documentId === documentId || names.at > asked) return found;
  // The page's own may have been stored a moment ago, and comes before another page's of that name.
  const later = known();
  return find(later && later.at > asked ? later : readNames(store, workspaceId));
}

export function createPhotoStore(
  { store, runtime, workspaceId }: LocalWorkspace,
  files: ImageFiles,
): PhotoStore {
  async function add({ documentId, name, contentType, data }: NewImage): Promise<Attachment> {
    const type = contentTypeOfFile(name, contentType);
    if (!Object.hasOwn(EXTENSIONS, type))
      throw new LydieError("invalid_input", "Choose a PNG, JPEG, GIF, WebP or AVIF image.");
    // Embeds find a file by name. Names in the trash count: a restore must not clash.
    const existing = await store.query(queries.attachments(workspaceId, { includeDeleted: true }));
    const taken = new Set(existing.map((attachment) => keyOf(attachment.filename)));
    return addAttachment(
      runtime,
      files,
      {
        workspaceId,
        documentId,
        filename: unusedName(nameFor(name, type), taken),
        contentType: type,
        data,
      },
      // The editor's own history takes the image out of the text, as with every edit to it.
      { history: false },
    );
  }

  // One at a time, so two called "image.png" cannot both find the name free.
  let last: Promise<unknown> = Promise.resolve();

  return {
    add(image) {
      const added = last.then(() => add(image));
      last = added.catch(() => {});
      return added;
    },
    async remove(id) {
      await runtime.execute("attachment.delete", { id }, { history: false });
      await runtime.execute("attachment.purge", { id });
    },
  };
}

export function createLocalImages(workspace: LocalWorkspace, files: ImageFiles): LocalImages {
  const photos = createPhotoStore(workspace, files);
  return {
    photos,
    async resolve({ documentId, src }) {
      const text = src.trim();
      if (/^data:image\//i.test(text)) return { kind: "url", url: text };
      if (!attachmentIdIn(text)) {
        if (/^https?:\/\//i.test(text)) return { kind: "url", url: text };
        if (text.startsWith("//")) return { kind: "url", url: `https:${text}` };
        // Not `file:`: a page must not name files of the phone.
        if (!text || /^[a-z][a-z\d+.-]*:/i.test(text)) return { kind: "missing" };
      }
      const attachment = await findAttachment(workspace, documentId, text);
      if (!attachment || !(await files.has(attachment.sha256))) return { kind: "missing" };
      return { kind: "url", url: files.urlOf(attachment.sha256) };
    },
    add: async (image) => `![[${(await photos.add(image)).filename}]]`,
  };
}

// Makes the page of a shared item, here or in a hosted workspace. Either can be cut short anywhere and
// run again: ids come from the item, so the second time finds what the first one made.
import { attachmentRefusal, contentTypeOfFile } from "@lydie/contract";
import { addAttachment, sha256Hex } from "@lydie/runtime";
import type { Blob } from "@lydie/runtime";
import { queries } from "@lydie/store";
import { isApiError } from "@lydie/sync";
import type { Session } from "@lydie/sync";

import { markdownOf, titleOf } from "./capture-item.ts";
import type { CaptureItem } from "./capture-item.ts";
import type { LocalImages } from "./local-images.ts";
import type { LocalWorkspace } from "./local-workspace.ts";

// Why an item is still in the queue, in words for the person. "waiting": it goes by itself later.
export class CaptureHeld extends Error {
  override readonly name = "CaptureHeld";
  constructor(
    readonly kind: "waiting" | "refused",
    message: string,
  ) {
    super(message);
  }
}

export type LoadedFile = { id: string; name: string; type: string; data: Uint8Array };

export type CaptureFiles = {
  read(itemId: string, fileId: string): Promise<Uint8Array | null>;
  asJpeg(itemId: string, fileId: string): Promise<Uint8Array>;
};

const APPLE_ONLY = /^image\/(hei[cf]|tiff|bmp)/;
const DRAWN = /^image\/(png|jpeg|gif|webp|avif)$/;

async function load(
  files: CaptureFiles,
  item: CaptureItem,
  { id, name: written, type: declared }: CaptureItem["files"][number],
): Promise<LoadedFile> {
  // Characters that end an embed's target or cannot be in a file's name, as in local-images.ts.
  const name = written.replace(/[[\]|#^\\/:*?"<>]/g, "-").trim() || "File";
  const type = contentTypeOfFile(name, declared);
  if (APPLE_ONLY.test(type)) {
    const data = await files.asJpeg(item.id, id);
    return { id, name: `${name.replace(/\.[^.]+$/, "")}.jpg`, type: "image/jpeg", data };
  }
  const data = await files.read(item.id, id);
  if (!data) throw new CaptureHeld("refused", `“${name}” is missing.`);
  return { id, name, type, data };
}

function unusedName(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} ${n}${ending}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

export async function saveLocal(
  item: CaptureItem,
  files: CaptureFiles,
  workspace: LocalWorkspace & { images: LocalImages; blob: Blob },
): Promise<void> {
  const { store, runtime, workspaceId, images, blob } = workspace;
  const found = await store.getDoc(item.id);
  if (found?.document.deletedAt) return;
  const hasFiles = item.files.length > 0;
  if (!found) {
    await runtime.execute(
      "doc.create",
      {
        workspaceId,
        id: item.id,
        title: titleOf(item),
        ...(hasFiles ? {} : { markdown: markdownOf(item) }),
      },
      { history: false },
    );
  }
  if (!hasFiles) return;

  const attached = await store.query(queries.attachments(workspaceId, { documentId: item.id }));
  const taken = new Set(attached.map(({ filename }) => filename.toLowerCase()));
  const embeds: string[] = [];
  for (const entry of item.files) {
    const { name, type, data } = await load(files, item, entry);
    const sha256 = await sha256Hex(data);
    const before = attached.find((attachment) => attachment.sha256 === sha256);
    if (before) {
      embeds.push(`![[${before.filename}]]`);
    } else if (DRAWN.test(type)) {
      embeds.push(await images.add({ documentId: item.id, name, contentType: type, data }));
    } else {
      const filename = unusedName(name, taken);
      await addAttachment(
        runtime,
        blob,
        { workspaceId, documentId: item.id, filename, contentType: type, data },
        { history: false },
      );
      embeds.push(`![[${filename}]]`);
    }
  }
  const body = (await store.getDoc(item.id))?.body?.markdown.trim() ?? "";
  // The page shows in the lists before its files are in, so it may have been written on.
  const missing = embeds.filter((embed) => !body.includes(embed));
  const markdown = body ? [body, ...missing].join("\n\n") : markdownOf(item, embeds);
  if (body && missing.length === 0) return;
  await runtime.execute("doc.updateBody", { id: item.id, markdown }, { history: false });
}

type Upload = { method: string; url: string; headers: Record<string, string> };

const isCode = (error: unknown, code: string) => isApiError(error) && error.code === code;

// Through the API and not this phone's database, which takes no text for a hosted page (AGENTS.md).
export async function saveHosted(
  item: CaptureItem,
  files: CaptureFiles,
  session: Pick<Session, "api" | "user" | "state">,
): Promise<void> {
  const { destination } = item;
  if (destination.kind !== "hosted") throw new Error("Not for a hosted workspace");
  if (session.user()?.id !== destination.userId) {
    throw new CaptureHeld("waiting", "Sign in to the account it was shared to.");
  }
  if (session.state.get().status !== "signed-in") {
    throw new CaptureHeld("waiting", "Sign in again to save it.");
  }
  const { api } = session;
  const { workspaceId } = destination;
  try {
    const taken = new Set<string>();
    const stored = [];
    // The bytes first: what the server will not take then leaves no page without its file.
    for (const entry of item.files) {
      const { id, name, type, data } = await load(files, item, entry);
      if (attachmentRefusal({ name, contentType: type }, { hosted: true, importing: false })) {
        throw new CaptureHeld("refused", `Lydie Cloud does not take files like “${name}”.`);
      }
      const about = { contentType: type, size: data.byteLength, sha256: await sha256Hex(data) };
      const { upload } = await api.post<{ upload: Upload | null }>("/v1/attachments/uploads", {
        workspaceId,
        documentId: null,
        ...about,
      });
      if (upload) await send(api.fetch, upload, data);
      stored.push({ id, filename: unusedName(name, taken), ...about });
    }
    const embeds = stored.map(({ filename }) => `![[${filename}]]`);
    const markdown = markdownOf(item, embeds);
    let isNew = true;
    try {
      await api.post("/v1/documents", {
        workspaceId,
        id: item.id,
        parentId: null,
        // Left out, every member would see the page.
        teamspaceId: null,
        title: titleOf(item),
        ...(markdown ? { markdown } : {}),
      });
    } catch (error) {
      if (!isCode(error, "conflict")) throw error;
      isNew = false;
    }
    for (const file of stored) {
      try {
        await api.post("/v1/attachments", { workspaceId, documentId: item.id, ...file });
      } catch (error) {
        // There from the time before, or the page has been deleted since.
        if (isCode(error, "conflict") || (!isNew && isCode(error, "not_found"))) continue;
        throw error;
      }
    }
  } catch (error) {
    throw heldBy(error);
  }
}

async function send(fetch: Session["api"]["fetch"], upload: Upload, data: Uint8Array) {
  const failed = new CaptureHeld("waiting", "A file could not be sent. Lydie tries again.");
  const response = await fetch(upload.url, {
    method: upload.method,
    headers: upload.headers,
    body: data as Uint8Array<ArrayBuffer>,
  }).catch(() => null);
  if (!response?.ok) throw failed;
}

function heldBy(error: unknown): unknown {
  if (!isApiError(error)) return error;
  if (error.outdated) return new CaptureHeld("waiting", "Update Lydie to save it.");
  if (error.kind === "auth") return new CaptureHeld("waiting", "Sign in again to save it.");
  if (error.kind === "network") return new CaptureHeld("waiting", "Waiting for a connection.");
  if (error.kind === "server")
    return new CaptureHeld("waiting", "Lydie Cloud did not answer. Lydie tries again.");
  return new CaptureHeld("refused", error.body?.message ?? error.message);
}

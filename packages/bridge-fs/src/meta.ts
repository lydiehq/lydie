// Lydie's own files in the vault, under `.lydie/`. Portable (vault-relative, no device state), small,
// and only written when they change, so they are safe to sync with iCloud, Dropbox or git:
//
//   workspace.json    { version, workspaceId, ...folder settings (settings.ts) }
//   ids.json          { "<key>": "<id>" } ids that differ from the default rule (see ids.ts)
//   order.json        { "<folder key>": ["name", …] } manual sibling order, where it differs from
//                     the default name order ("" is the top level)
//   trash.json        { "<id>": TrashRecord } documents Lydie moved to `.trash/`
//   attachments.json  { "<id>": AttachmentRecord } attachments added through Lydie
import { uuidsForUlids } from "@lydie/contract";

import type { VaultFiles } from "./files.ts";
import { isPlainRelativePath, isTrashKey, joinKey, META_DIR, TRASH_DIR } from "./paths.ts";

// The folder settings (see settings.ts) are optional keys here; unset ones use their defaults.
export type WorkspaceConfig = {
  version: 1;
  workspaceId: string;
  attachmentsFolder?: string;
  exclude?: string[];
  newNoteLocation?: "root" | "current" | "folder";
  newNoteFolder?: string;
  linkFormat?: "wiki" | "markdown";
  linkPath?: "shortest" | "relative" | "absolute";
  versionHistory?: "snapshots" | "git" | "off";
};

export type TrashRecord = {
  // Key under `.trash/`.
  key: string;
  title: string;
  deletedAt: string;
  // Only for the root of a trashed subtree: where it goes back to.
  parentId?: string | null;
  sortKey?: string;
};

export type AttachmentRecord = {
  path: string;
  workspaceId: string;
  documentId: string | null;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  createdBy: string | null;
  updatedBy: string | null;
};

export type MetaFiles = {
  ids: Record<string, string>;
  order: Record<string, string[]>;
  trash: Record<string, TrashRecord>;
  attachments: Record<string, AttachmentRecord>;
};

type MetaName = keyof MetaFiles;

const FILES: Record<MetaName, string> = {
  ids: "ids.json",
  order: "order.json",
  trash: "trash.json",
  attachments: "attachments.json",
};

async function readJson<T>(files: VaultFiles, path: string): Promise<T | null> {
  try {
    const text = await files.readText(path);
    if (text === null) return null;
    // Files written before ids were UUIDs name them as ULIDs: read as the same ids.
    return JSON.parse(uuidsForUlids(text)) as T;
  } catch (error) {
    // A broken file (a sync conflict, a bad hand edit) is treated as absent rather than fatal; it
    // is only overwritten when Lydie next needs to change it.
    console.warn(`[bridge-fs] ignoring unreadable ${path}:`, (error as Error).message);
    return null;
  }
}

function sorted<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

// Folders an attachment record may not name: Lydie's own files, the trash, other apps' settings.
const NOT_ATTACHMENTS = new Set([META_DIR, TRASH_DIR, ".obsidian", ".git"]);

// The records of a meta file whose paths are plain paths inside the vault. The files travel with a
// shared vault (git, Dropbox), so a record naming `../../.ssh/id_ed25519` or `/etc/passwd` is
// dropped (and logged) rather than read, served or deleted. Dropped records are removed from the
// file when Lydie next writes it.
function keepRecords<T>(
  name: string,
  records: Record<string, T> | null,
  valid: (record: T) => boolean,
): Record<string, T> {
  if (!records || typeof records !== "object" || Array.isArray(records)) return {};
  const out: Record<string, T> = {};
  for (const [id, record] of Object.entries(records)) {
    if (record && typeof record === "object" && valid(record)) out[id] = record;
    else console.warn(`[bridge-fs] ignoring ${name} record ${id}: not a path inside the vault`);
  }
  return out;
}

export const validAttachmentPath = (path: unknown): path is string =>
  isPlainRelativePath(path) && !NOT_ATTACHMENTS.has(path.split("/")[0]!);

const validTrashKey = (key: unknown): key is string =>
  isPlainRelativePath(key) && isTrashKey(key) && key !== TRASH_DIR;

const serialize = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export class VaultMeta {
  private written: Record<MetaName, string>;

  private constructor(
    private readonly vault: VaultFiles,
    readonly files: MetaFiles,
  ) {
    this.written = {
      ids: serialize(sorted(files.ids)),
      order: serialize(sorted(files.order)),
      trash: serialize(sorted(files.trash)),
      attachments: serialize(sorted(files.attachments)),
    };
  }

  static async load(vault: VaultFiles): Promise<VaultMeta> {
    const path = (name: MetaName) => joinKey(META_DIR, FILES[name]);
    const files: MetaFiles = {
      ids: (await readJson(vault, path("ids"))) ?? {},
      order: (await readJson(vault, path("order"))) ?? {},
      trash: keepRecords<TrashRecord>(FILES.trash, await readJson(vault, path("trash")), (r) =>
        validTrashKey(r.key),
      ),
      attachments: keepRecords<AttachmentRecord>(
        FILES.attachments,
        await readJson(vault, path("attachments")),
        (r) => validAttachmentPath(r.path) && /^[0-9a-f]{64}$/.test(String(r.sha256)),
      ),
    };
    const meta = new VaultMeta(vault, files);
    // Remember what is on disk byte for byte (absent files serialize as "{}").
    for (const name of Object.keys(FILES) as MetaName[]) {
      const text = await vault.readText(path(name)).catch(() => null);
      meta.written[name] = text ?? serialize({});
    }
    return meta;
  }

  // Writes the files whose content changed. Empty records are not created.
  async flush(): Promise<void> {
    for (const name of Object.keys(FILES) as MetaName[]) {
      const text = serialize(sorted(this.files[name] as Record<string, unknown>));
      if (text === this.written[name]) continue;
      await this.vault.write(joinKey(META_DIR, FILES[name]), text);
      this.written[name] = text;
    }
  }
}

export async function loadWorkspaceConfig(files: VaultFiles): Promise<WorkspaceConfig | null> {
  const config = await readJson<WorkspaceConfig>(files, joinKey(META_DIR, "workspace.json"));
  return config && typeof config.workspaceId === "string" ? config : null;
}

export async function saveWorkspaceConfig(
  files: VaultFiles,
  config: WorkspaceConfig,
): Promise<void> {
  await files.write(joinKey(META_DIR, "workspace.json"), serialize(config));
}

// Obsidian's attachment folder (`.obsidian/app.json` `attachmentFolderPath`), if it is a plain
// vault folder. Read-only: Lydie never writes `.obsidian/`.
export async function obsidianAttachmentFolder(files: VaultFiles): Promise<string | null> {
  const app = await readJson<{ attachmentFolderPath?: unknown }>(files, ".obsidian/app.json");
  const path = app?.attachmentFolderPath;
  if (typeof path !== "string") return null;
  const clean = path.replace(/^\/+|\/+$/g, "");
  if (!clean || clean.startsWith(".") || clean.includes("..")) return null;
  return clean;
}

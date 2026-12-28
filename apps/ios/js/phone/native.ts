// What the app does for the core besides SQLite and the network: files, the keychain, the system's sheets.
// Each is a name and JSON (`Core.provide` in Swift), and bytes for a file's contents.
import { createQueueFiles } from "@lydie/host";
import type {
  AccountFiles,
  AppleCredential,
  NativePush,
  NativeSecrets,
  SharedFolder,
} from "@lydie/host";

import { ask, host } from "../host.ts";

export type Folders = {
  documents: string;
  library: string;
  caches: string;
  temporary: string;
  // The App Group's; a build without its entitlement has none.
  shared?: string;
};
export const folders = (globalThis as unknown as { __folders: Folders }).__folders;

export const native = <T>(name: string, input: unknown = null): Promise<T> =>
  ask<string>((call) => host.native(call, name, JSON.stringify(input))).then(
    (json) => JSON.parse(json) as T,
  );

export const keychain: NativeSecrets = {
  getItemAsync: (key) => ask((call) => host.secret(call, "get", key, null)),
  setItemAsync: (key, value) => ask((call) => host.secret(call, "set", key, value)),
  deleteItemAsync: (key) => ask((call) => host.secret(call, "delete", key, null)),
};

export type FileInfo = { name: string; isFolder: boolean; modifiedAt: number };
export const files = {
  exists: (path: string) => native<boolean>("file.exists", { path }),
  list: (path: string) => native<FileInfo[]>("file.list", { path }),
  remove: (path: string) => native<null>("file.remove", { path }),
  move: (path: string, to: string) => native<null>("file.move", { path, to }),
  excludeFromBackup: (paths: string[]) => native<null>("file.excludeFromBackup", { paths }),
  read: (path: string) => ask<ArrayBuffer | null>((call) => host.fileRead(call, path)),
  // Whole or not at all, with the folders it is in.
  write: (path: string, data: Uint8Array) =>
    ask<void>((call) => host.fileWrite(call, path, data.slice().buffer)),
};

export const openAuthSession = (url: string, returnTo: string) =>
  native<{ type: string; url?: string | null }>("auth.web", { url, returnTo });
export const askApple = (hashedNonce: string, wantsName: boolean) =>
  native<AppleCredential | { cancelled: true }>("auth.apple", {
    nonce: hashedNonce,
    wantsName,
  }).then((answer) => {
    if ("cancelled" in answer)
      throw Object.assign(new Error("Cancelled"), { code: "ERR_REQUEST_CANCELED" });
    return answer;
  });

const KEY = /^[0-9a-f]{64}$/;

// Attachment bytes by their SHA-256, where the React Native app has them (local-images-native.ts).
export function imageFiles(root = `${folders.documents}/attachments`) {
  const pathOf = (key: string) => {
    if (!KEY.test(key)) throw new Error(`Invalid attachment key "${key}"`);
    return `${root}/${key.slice(0, 2)}/${key}`;
  };
  return {
    put: (key, data) => files.write(pathOf(key), data),
    async get(key) {
      const data = await files.read(pathOf(key));
      return data && new Uint8Array(data);
    },
    delete: (key) => files.remove(pathOf(key)).then(() => {}),
    has: (key) => files.exists(pathOf(key)),
    urlOf: (key) => `file://${encodeURI(pathOf(key))}`,
    async list() {
      const found = await files.list(root);
      const inside = await Promise.all(
        found.filter((each) => each.isFolder).map(({ name }) => files.list(`${root}/${name}`)),
      );
      return inside
        .flat()
        .filter(({ name }) => KEY.test(name))
        .map(({ name, modifiedAt }) => ({ key: name, modifiedAt }));
    },
  } satisfies AccountFiles;
}
export const accountImages = (userId: string) =>
  `${folders.documents}/account-attachments/${userId}`;

export const push: NativePush = {
  permission: () => native("push.permission"),
  request: () => native("push.request"),
  address: () => native("push.address"),
};

const shared = folders.shared && `${folders.shared}/capture`;
// Shared with the extensions, which read these names (Extensions/Share/CaptureQueue.swift, Widget).
export const sharedFolder: SharedFolder = {
  list: async (path) => (shared ? files.list(`${shared}/${path}`) : []),
  async read(path) {
    const data = shared ? await files.read(`${shared}/${path}`) : null;
    return data && new Uint8Array(data);
  },
  async write(path, data) {
    if (!shared) return;
    await files.write(`${shared}/${path}`, data);
    // Names from hosted workspaces stay out of backups, as their databases do. Each write is a new file.
    await files.excludeFromBackup([`${shared}/${path}`]);
  },
  async move(from, to) {
    if (shared) await files.move(`${shared}/${from}`, `${shared}/${to}`);
  },
  async remove(path) {
    if (shared) await files.remove(`${shared}/${path}`);
  },
};

let copies = 0;
export const queueFiles = createQueueFiles(sharedFolder, {
  async asJpeg(path) {
    const copy = `${folders.temporary}/shared-${++copies}.jpg`;
    try {
      await native("image.jpeg", { path: `${shared}/${path}`, to: copy });
      const data = await files.read(copy);
      if (!data) throw new Error("The image could not be read.");
      return new Uint8Array(data);
    } finally {
      await files.remove(copy);
    }
  },
});
export const reloadWidgets = () => void native("widgets.reload").catch(() => {});

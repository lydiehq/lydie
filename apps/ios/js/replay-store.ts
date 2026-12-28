// What the harness takes from Node, here: a store, and a folder for its file.
import { createSchema, createStore } from "@lydie/store";

import { HostDatabase } from "./database.ts";
import { folders } from "./phone/native.ts";

let made = 0;
export const mkdtempSync = (prefix: string) => `${prefix}${Date.now()}-${++made}`;
export const rmSync = () => {};
export const tmpdir = () => folders.temporary;
// Beside each other, not in a folder: nothing here makes one.
export const join = (...parts: string[]) => {
  const [first, ...rest] = parts;
  return [first!, ...rest].join(rest[0] === "workspace.sqlite" ? "-" : "/");
};

export const openNodeStore = ({ path }: { path: string }) =>
  createStore(new HostDatabase(path, createSchema("local")));

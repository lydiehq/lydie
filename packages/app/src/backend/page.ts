// The backends as a page uses them: with an address for the bytes it shows.
import { createLocalBackend as createLocal } from "./local.ts";
import type { LocalBackend, LocalBackendOptions } from "./local.ts";
import { createRemoteBackend as createRemote } from "./remote.ts";

const objectUrl = (data: Uint8Array, type: string) =>
  URL.createObjectURL(new Blob([data as BlobPart], { type }));

export const createLocalBackend = (options: LocalBackendOptions): LocalBackend =>
  createLocal({ objectUrl, ...options });

export const createRemoteBackend: typeof createRemote = (channel, options) =>
  createRemote(channel, { objectUrl, ...options });

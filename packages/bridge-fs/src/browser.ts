// `@lydie/bridge-fs/browser`: the file bridge where there is no Node, over a folder of directory
// handles (OPFS, a picked folder) or in memory. The same bridge and opener as `openVault`; the host
// passes the database and where snapshots live.
export { BRIDGE_ACTOR } from "./bridge.ts";
export type { Bridge, FileConflict, IndexReport, VaultStatus } from "./bridge.ts";
export { dominantEol, headFor, mergeFrontmatter, readContent, withId } from "./content.ts";
export type {
  AttachedPeer,
  Landed,
  PeerDocument,
  PeerFolder,
  PeerHooks,
  PeerRead,
  PeerResult,
} from "./peer.ts";
export { FolderMismatchError, finishFolderFrom, writeFolderFrom } from "./from-database.ts";
export type { DatabaseWorkspace } from "./from-database.ts";
export { handleVaultFiles } from "./handle-files.ts";
export type { DirectoryHandle, FileHandle, WritableFile } from "./handle-files.ts";
export { deriveId } from "./ids.ts";
export { memoryVaultFiles } from "./memory-files.ts";
export type { MemoryVaultFiles } from "./memory-files.ts";
export { LOCAL_USER, openVaultWith, runnableOperations } from "./open-vault.ts";
export type { Vault, VaultSetup } from "./open-vault.ts";
export type { VaultChange, VaultFiles } from "./files.ts";
export type { Unsaved } from "./unsaved.ts";

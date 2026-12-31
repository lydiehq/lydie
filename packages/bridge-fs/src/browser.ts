// `@lydie/bridge-fs/browser`: the file bridge where there is no Node, over a folder of directory
// handles (OPFS, a picked folder) or in memory. The same bridge and opener as `openVault`; the host
// passes the database and where snapshots live.
export { BRIDGE_ACTOR } from "./bridge.ts";
export type { IndexReport, VaultStatus } from "./bridge.ts";
export { FolderMismatchError, finishFolderFrom, writeFolderFrom } from "./from-database.ts";
export type { DatabaseWorkspace } from "./from-database.ts";
export { handleVaultFiles } from "./handle-files.ts";
export type { DirectoryHandle, FileHandle, WritableFile } from "./handle-files.ts";
export { memoryVaultFiles } from "./memory-files.ts";
export type { MemoryVaultFiles } from "./memory-files.ts";
export { LOCAL_USER, openVaultWith, runnableOperations } from "./open-vault.ts";
export type { Vault, VaultSetup } from "./open-vault.ts";
export type { VaultChange, VaultFiles } from "./files.ts";
export type { Unsaved } from "./unsaved.ts";

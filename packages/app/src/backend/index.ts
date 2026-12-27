// `@lydie/app/backend`: Backend implementations and their transport. Free of React, DOM and Node
// imports, so the Electron main process can import it to serve the renderer.
export { createEventHub, createLocalBackend } from "./local.ts";
export type { LocalBackend } from "./local.ts";
export { createRemoteBackend } from "./remote.ts";
export { createVaultDocuments } from "./vault-documents.ts";
export { serveBackend } from "./serve.ts";
export { backendService } from "./service.ts";
export type { BackendContract } from "./service.ts";
export { markdownExtract } from "./extract.ts";
export { handledOperations } from "./registry.ts";

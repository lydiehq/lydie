// `@lydie/app/backend`: Backend implementations and their transport. Free of React and
// Node, so the Electron main process can import it to serve the renderer; what a page adds is in page.ts.
export { createEventHub } from "./local.ts";
export type { LocalBackend } from "./local.ts";
export { createLocalBackend, createRemoteBackend } from "./page.ts";
export { createVaultDocuments } from "./vault-documents.ts";
export { serveBackend } from "./serve.ts";
export { backendService } from "./service.ts";
export type { BackendContract } from "./service.ts";
export { markdownExtract } from "./extract.ts";
export { handledOperations } from "./registry.ts";

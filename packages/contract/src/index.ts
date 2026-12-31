export * from "./access.ts";
export * from "./activity.ts";
export * from "./attachment-names.ts";
export * from "./attachment-types.ts";
export * from "./cut-text.ts";
export * from "./pace.ts";
export * from "./dates.ts";
export * from "./database/clips.ts";
export * from "./database/index.ts";
export { appName } from "./app-name.ts";
export * from "./entities.ts";
export * from "./errors.ts";
export * from "./events.ts";
export * from "./favorite.ts";
export * from "./fold-text.ts";
export * from "./folder/index.ts";
export * from "./getting-started.ts";
export * from "./ids.ts";
export * from "./layout.ts";
export * from "./link-keys.ts";
export * from "./quote.ts";
export * from "./own-value.ts";
export * from "./secrets.ts";
export * from "./recents.ts";
export * from "./slug.ts";
export * from "./spaces.ts";
export * from "./templates.ts";
export * from "./web-url.ts";
export * from "./thread.ts";
export * from "./trash-rule.ts";
export * from "./unsaved-text.ts";
export * from "./upload.ts";
export * from "./version.ts";
export { SCOPES, defineOperation, defineQuery, hasScope, mcpToolOf } from "./define.ts";
export type {
  AnyOperation,
  CliProjection,
  HttpMethod,
  InputOf,
  McpNone,
  McpProjection,
  McpToolSpec,
  OperationConfig,
  OperationDef,
  OperationKind,
  OutputOf,
  ParsedInputOf,
  QueryConfig,
  RestProjection,
  Scope,
  UiProjection,
  UndoSpec,
} from "./define.ts";
export * from "./clipper-key.ts";
export * from "./clipper-native.ts";
export * from "./operations/activity.ts";
export * from "./operations/attachment.ts";
export * from "./operations/database.ts";
export * from "./operations/doc.ts";
export * from "./operations/favorite.ts";
export * from "./operations/history.ts";
export * from "./capture.ts";
export * from "./operations/inbox.ts";
export * from "./operations/thread.ts";
export * from "./operations/trash.ts";
export * from "./operations/template.ts";
export * from "./operations/workspace.ts";
export { createRegistry, operations } from "./registry.ts";
export type { OperationId, Operations, Registry, RegistryOf } from "./registry.ts";
export * from "./projections/index.ts";

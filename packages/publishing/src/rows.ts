// The records the publishing engine reads and writes through its host. Timestamps are ISO 8601
// strings; a host that stores dates converts at its edge. The const arrays are the values a host
// must store and accept, and the core's tables take their enums from them.

export const itemStates = [
  "draft",
  "scheduled",
  "publishing",
  "published",
  "updated_pending",
  "failed",
  "unpublished",
  "diverged",
] as const;
export type ItemState = (typeof itemStates)[number];

export const runStatuses = [
  "queued",
  "running",
  "succeeded",
  "partial",
  "failed",
  "cancelled",
] as const;
export type RunStatus = (typeof runStatuses)[number];

export const runActions = ["publish", "unpublish", "resolve"] as const;
export type RunAction = (typeof runActions)[number];

// Manual runs are the requester's; auto runs follow document changes; poll runs look for remote
// edits.
export const runTriggers = ["manual", "auto", "poll"] as const;
export type RunTrigger = (typeof runTriggers)[number];

export const runStepStatuses = ["ok", "skipped", "error", "info"] as const;
export type RunStepStatus = (typeof runStepStatuses)[number];

export type RunStep = {
  at: string;
  step: string;
  status: RunStepStatus;
  documentId?: string;
  ms?: number;
  detail?: Record<string, unknown>;
};

export const connectionStatuses = ["active", "error"] as const;
export type ConnectionStatus = (typeof connectionStatuses)[number];

// An account at a destination. Without its secrets: the engine gets them only through
// `connections.credentials`.
export type Connection = {
  id: string;
  workspaceId: string;
  connector: string;
  name: string;
  // The connector's auth method type ("token", "oauth2", "generated"), as stored.
  authMethod: string;
  settings: Record<string, unknown>;
  status: ConnectionStatus;
  lastError: string | null;
};

// A document, or a document and its subpages, published to one connection.
export type Publication = {
  id: string;
  workspaceId: string;
  connectionId: string;
  documentId: string;
  includeSubpages: boolean;
  // Only documents whose property matches are published.
  filter: { property: string; equals: unknown } | null;
  // The connector's publication config, validated by its configSchema when a run starts.
  config: Record<string, unknown>;
  autoPublish: boolean;
  lastRunAt: string | null;
  createdBy: string | null;
};

// One document at one destination.
export type PublicationItem = {
  id: string;
  publicationId: string;
  workspaceId: string;
  documentId: string;
  state: ItemState;
  externalId: string | null;
  externalUrl: string | null;
  // Hash of the rendered payload last published.
  lastPublishedHash: string | null;
  lastPublishedAt: string | null;
  // The destination's hash right after our last write: a different one later is a remote edit.
  lastRemoteHash: string | null;
  // What was last published, in the destination's format: the base of three-way merges.
  lastPublishedContent: string | null;
  // Rendered ↔ source substitutions of the last publish, to map remote edits back.
  lastRewrites: Array<[string, string]> | null;
  // Set before a remote create and cleared once it is recorded: a retry that finds it looks for
  // the item at the destination instead of creating it twice.
  pendingSince: string | null;
  pendingHash: string | null;
  divergence: Record<string, unknown> | null;
  lastError: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
};

export type ItemPatch = Partial<
  Omit<
    PublicationItem,
    "id" | "publicationId" | "workspaceId" | "documentId" | "createdAt" | "updatedAt"
  >
>;

// Fields left out take the row's defaults (state "draft", the rest null).
export type NewItem = Pick<PublicationItem, "id" | "publicationId" | "workspaceId" | "documentId"> &
  ItemPatch;

// One run of a publication. Retried attempts are the same run: `attempt` counts them and `steps`
// keeps growing.
export type Run = {
  id: string;
  publicationId: string;
  workspaceId: string;
  action: RunAction;
  trigger: RunTrigger;
  // resolve: { documentId, resolution }; publish: { force, import }.
  options: Record<string, unknown>;
  status: RunStatus;
  attempt: number;
  runAt: string;
  steps: RunStep[];
  summary: Record<string, number> | null;
  error: Record<string, unknown> | null;
  // A user id: who asked for it, or for auto and poll runs the publication's creator.
  requestedBy: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

// A document a publication covers. `pathIds` are its ancestors from the publication's root down,
// without itself (empty for the root).
export type ScopeDoc = {
  id: string;
  title: string;
  properties: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  pathIds: string[];
};

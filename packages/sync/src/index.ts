// @lydie/sync: the client's cloud sync peer.
export { createAttachmentSync, sha256Hex } from "./attachments.ts";
export { createImageProxy } from "./images.ts";
export type { ImageProxy } from "./images.ts";
export type {
  AttachmentProgress,
  AttachmentSync,
  AttachmentSyncOptions,
  PutTransport,
  UploadTarget,
} from "./attachments.ts";
export { AbortedError, backoffDelay, createMutex, sleep } from "./backoff.ts";
export type { BackoffOptions } from "./backoff.ts";
export { ACCESS_REVOKED_CODE, createCollab, textIn } from "./collab/collab.ts";
export { wordsOf } from "./pages/text.ts";
export type {
  Collab,
  CollabConnection,
  CollabDocState,
  CollabDocStatus,
  CollabDocument,
  CollabOptions,
  CollabPoolStatus,
  CollabToken,
  CollabUser,
} from "./collab/collab.ts";
export { createMemoryYjsPersistence } from "./collab/persistence.ts";
export type { YjsPersistence } from "./collab/persistence.ts";
export { createConnector } from "./connector.ts";
export type { ConnectorOptions, LydieConnector, SyncToken } from "./connector.ts";
export { deterministicUuid, planHandoff, runHandoff } from "./handoff.ts";
export type {
  HandoffBodies,
  HandoffOptions,
  HandoffPhase,
  HandoffPlan,
  HandoffProgress,
  HandoffResult,
  HandoffSource,
  HandoffSummary,
  HandoffTarget,
} from "./handoff.ts";
export { createSignedOutUsers, forgetSignedOutUsers, hasUnsyncedChanges } from "./account-data.ts";
export type { ForgetSignedOutOptions } from "./account-data.ts";
export {
  colourFor,
  createHostedBackendParts,
  forgetUnreadableWhenSynced,
  pushPendingWhenSynced,
  SignInRequiredError,
  whenServerHas,
} from "./hosted.ts";
export type { HostedParts, HostedPartsOptions } from "./hosted.ts";
export { createHostedSearch } from "./search.ts";
export type { HostedSearch, HostedSearchOptions, SearchHitShape } from "./search.ts";
export { createHostedVersions, VERSIONS_OFFLINE } from "./versions.ts";
export type { HostedVersions, HostedVersionsOptions } from "./versions.ts";
export { ApiError, createApiClient, isApiError } from "./http.ts";
export type { ApiClient, ApiClientOptions, ApiErrorKind } from "./http.ts";
export {
  CHECK_TIMEOUT_MS,
  createNonce,
  createPkce,
  createScopePreference,
  createSession,
  DIFFERENT_ACCOUNT,
  formatScope,
  hostedDatabaseName,
  sessionStorageKey,
  storedSessionUserId,
  parseScope,
  readProviderReturn,
  acceptProviderReturn,
  beginProviderSignIn,
  PROVIDER_STATE_PARAM,
  PROVIDER_SIGN_IN_TTL_MS,
  MAX_PENDING_SIGN_INS,
  TWO_FACTOR_REQUIRED,
  withoutProviderReturn,
} from "./session.ts";
export type {
  AcceptedProviderReturn,
  AppleIdentity,
  AuthProvider,
  PendingSignInStorage,
  ScopeChoice,
  SecondFactor,
  Session,
  SessionOptions,
  SessionState,
  SessionUser,
  TeamspaceSummary,
  TwoFactorSetup,
  WindowScope,
  WorkspaceSummary,
} from "./session.ts";
export { createHostedSync, deriveStatus, toBackendStatus, withPageText } from "./sync.ts";
export type {
  BackendStatusShape,
  HostedSync,
  HostedSyncOptions,
  SyncPhase,
  SyncReason,
  SyncStatus,
} from "./sync.ts";
export type {
  AppLifecycle,
  AppliedOperation,
  BlobPort,
  FetchLike,
  KeyValueStorage,
  Observable,
  SecretStorage,
  UserActor,
} from "./types.ts";
export { createObservable } from "./types.ts";
export { createUploader, MAX_BATCH, settle } from "./upload.ts";
export type {
  DrainResult,
  OplogPort,
  RejectedChange,
  Uploader,
  UploaderOptions,
  UploadResult,
  UploadWarning,
} from "./upload.ts";
export { ACCOUNT_SERVICE, accountService, toWire } from "./account-service.ts";
export type {
  AccountServiceContract,
  AccountWireState,
  HandoffOutcomeWire,
  SyncWire,
  WindowScopeInfo,
  Wire,
  WireError,
} from "./account-service.ts";

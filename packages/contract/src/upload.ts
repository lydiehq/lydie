// Two versions of a page's body that did not merge, kept until someone picks (the app's
// `doc_conflicts` row).
export type DocConflict = {
  // Document id.
  id: string;
  workspaceId: string;
  // Who raised it, e.g. "sync" or "file"; the UI shows a marker either way.
  kind: string;
  details: unknown;
  detectedAt: string;
};

// The conflict of an uploaded body: the server kept its version.
export type UploadConflict = DocConflict & {
  kind: "sync";
  details: {
    operationId: string | null;
    operation: "doc.updateBody";
    reason: "conflict" | "unknown_base";
    serverVersion: string;
    theirs: string;
    // What the app uploaded.
    ours: string;
    base: string | null;
    conflicts: { base: string; ours: string; theirs: string }[];
    // The merge with git-style markers (only for reason "conflict").
    marked: string | null;
  };
};

// One entry of `POST /v1/sync/upload`'s response, in request order.
export type UploadResult = {
  id: string | null;
  operation: string | null;
  status: "applied" | "rejected";
  // The server had this id already; `status` is the first outcome.
  duplicate?: true;
  warnings?: string[];
  conflicts?: UploadConflict[];
  // As an ErrorEnvelope's, whose codes may be newer than those this version knows.
  error?: { code: string; message: string; hint?: string; details?: unknown };
};

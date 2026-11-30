// Version history of a hosted workspace: the runtime's `versions` port in a synced window
// (@lydie/runtime `VersionsPort`, restated here). The server keeps the versions (collab takes
// them), so listing, reading and restoring are requests to the API. A restore is merged into the
// live document there, as a new edit, and reaches this device through collab; the runtime writes
// no body for it and queues nothing for upload.
import { LydieError } from "@lydie/contract";
import type { DocumentVersion, ErrorCode } from "@lydie/contract";

import { isApiError } from "./http.ts";
import type { ApiClient } from "./http.ts";

export type HostedVersions = {
  list(documentId: string, limit: number): Promise<DocumentVersion[]>;
  get(
    documentId: string,
    versionId: string,
  ): Promise<{ version: DocumentVersion; markdown: string } | null>;
  restore(
    documentId: string,
    versionId: string,
  ): Promise<{
    versionId: string | null;
    previousVersionId: string | null;
    version: string;
  } | null>;
};

export type HostedVersionsOptions = {
  // Gives up after this long, as if offline. Default 15 s: someone is waiting on the answer.
  timeoutMs?: number;
};

export const VERSIONS_OFFLINE =
  "Version history is kept in Lydie Cloud, which cannot be reached right now. Check your connection and try again.";

const CODES: readonly string[] = [
  "invalid_input",
  "not_found",
  "conflict",
  "forbidden",
  "unknown_operation",
  "internal",
] satisfies readonly ErrorCode[];

// The API's answer as the runtime's errors, worded for the person who asked.
function failure(error: unknown): Error {
  if (!isApiError(error)) return error instanceof Error ? error : new Error(String(error));
  if (error.kind === "network") return new LydieError("internal", VERSIONS_OFFLINE);
  if (error.kind === "auth") {
    return new LydieError("forbidden", "Sign in to Lydie Cloud again to see version history.");
  }
  const code = CODES.includes(error.code) ? (error.code as ErrorCode) : "internal";
  return new LydieError(code, error.body?.message ?? error.message);
}

const missing = (error: unknown) => isApiError(error) && error.status === 404;

export function createHostedVersions(
  api: ApiClient,
  options: HostedVersionsOptions = {},
): HostedVersions {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const path = (documentId: string, versionId?: string) =>
    `/v1/documents/${encodeURIComponent(documentId)}/versions${
      versionId === undefined ? "" : `/${encodeURIComponent(versionId)}`
    }`;

  return {
    async list(documentId, limit) {
      try {
        const { versions } = await api.get<{ versions: DocumentVersion[] }>(
          `${path(documentId)}?limit=${limit}`,
          { timeoutMs },
        );
        return versions;
      } catch (error) {
        throw failure(error);
      }
    },

    async get(documentId, versionId) {
      try {
        return await api.get<{ version: DocumentVersion; markdown: string }>(
          path(documentId, versionId),
          { timeoutMs },
        );
      } catch (error) {
        if (missing(error)) return null;
        throw failure(error);
      }
    },

    async restore(documentId, versionId) {
      try {
        return await api.post<{
          versionId: string | null;
          previousVersionId: string | null;
          version: string;
        }>(`${path(documentId, versionId)}/restore`, {}, { timeoutMs });
      } catch (error) {
        if (missing(error)) return null;
        throw failure(error);
      }
    },
  };
}

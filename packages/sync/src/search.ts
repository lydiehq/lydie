// Full-text search of a hosted workspace on the server. A device keeps the bodies of the pages it
// opened (and a few fetched ahead), so its own index finds every title but not every page's text.
import type { ApiClient } from "./http.ts";

export type SearchHitShape = { id: string; title: string; snippet: string; score: number };

export type HostedSearch = (
  input: { workspaceId: string; query: string; limit?: number },
  signal?: AbortSignal,
) => Promise<SearchHitShape[]>;

export type HostedSearchOptions = {
  // Gives up after this long, as if offline: the device's own hits are already showing.
  timeoutMs?: number;
};

export function createHostedSearch(
  api: ApiClient,
  options: HostedSearchOptions = {},
): HostedSearch {
  return async ({ workspaceId, query, limit }, signal) => {
    const params = new URLSearchParams({ query });
    if (limit !== undefined) params.set("limit", String(limit));
    const { hits } = await api.get<{ hits: SearchHitShape[] }>(
      `/v1/workspaces/${encodeURIComponent(workspaceId)}/search?${params}`,
      { timeoutMs: options.timeoutMs ?? 8000, ...(signal ? { signal } : {}) },
    );
    return hits;
  };
}

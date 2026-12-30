import type { Transaction } from "prosemirror-state";

import type { Request } from "./types";

// The transaction meta a command puts its requests under; the Session hands them to the host in
// `Update.requests`, `@lydie/plume-web` to its `onRequest`.
export const REQUEST = "plumeRequest";

export function request(tr: Transaction, ...requests: Request[]): Transaction {
  if (!requests.length) return tr;
  const held = (tr.getMeta(REQUEST) as Request[] | undefined) ?? [];
  return tr.setMeta(REQUEST, held.concat(requests));
}

export function requestsOf(tr: Transaction): readonly Request[] {
  return (tr.getMeta(REQUEST) as Request[] | undefined) ?? [];
}

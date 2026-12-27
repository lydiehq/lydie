import { isSheet } from "@lydie/contract";
import type { DatabaseDefinition } from "@lydie/contract";
import { useEffect, useState } from "react";

import { createRowPrefetch } from "@/core/collection-prefetch";
import { useCore } from "@/core/react";

// Call it with the pages on screen. A sheet's rows have no text to fetch.
export function usePrefetchRows({ database }: DatabaseDefinition) {
  const { hosted } = useCore();
  const [rows] = useState(() => createRowPrefetch((ids) => hosted?.prefetch(ids)));
  useEffect(() => rows.close, [rows]);
  const records = isSheet(database.config);
  return (ids: readonly string[]) => {
    if (hosted && !records) rows.show(ids);
  };
}

import type { DatabaseProperty, ViewRow } from "@lydie/contract";
import { rowValue } from "@lydie/contract/collection";
import { useEffect, useState } from "react";

import { alertFailure } from "@/components/alert-failure";
import { setValue } from "@/core/collection-row";
import { useCore } from "@/core/react";

// A checkbox of a page, ahead of the store so that it answers the finger.
export function useCheck(property: DatabaseProperty, row: ViewRow) {
  const core = useCore();
  const stored = rowValue(property, row) === true;
  const [ahead, setAhead] = useState<boolean | null>(null);
  useEffect(() => setAhead(null), [stored]);
  const on = ahead ?? stored;
  return {
    on,
    set(to: boolean) {
      setAhead(to);
      setValue(core, property, row.id, to).catch((error: unknown) => {
        setAhead(null);
        alertFailure(`Could not change ${property.name}`)(error);
      });
    },
  };
}

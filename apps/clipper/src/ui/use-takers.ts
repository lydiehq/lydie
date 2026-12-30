import { useEffect, useState } from "react";

import type { Destination } from "../destinations.ts";
import type { Taker } from "../takers.ts";
import { cachedTakers, requestTakers } from "../takers.ts";

// The collections that take clips in a cloud workspace: the last answer at once, then the
// server's. Null while unknown, and for a folder.
export function useTakers(destination: Destination | null): Taker[] | null {
  const id = destination?.kind === "cloud" ? destination.id : null;
  const [answer, setAnswer] = useState<{ id: string; takers: Taker[] | null } | null>(null);

  useEffect(() => {
    if (!id) return;
    let live = true;
    const show = (takers: Taker[] | null) => {
      if (live) setAnswer({ id, takers });
    };
    void cachedTakers(id)
      .then(show, () => undefined)
      .then(() => requestTakers(id))
      .then(show, () => undefined);
    return () => {
      live = false;
    };
  }, [id]);

  return answer?.id === id ? (answer?.takers ?? null) : null;
}

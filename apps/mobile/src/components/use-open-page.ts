import { queries } from "@lydie/store";
import { useRouter } from "expo-router";
import { useCallback } from "react";

import { useCore } from "@/core/react";

// `prepare` on press-in starts reading the page, so it has its content when it slides in.
export function useOpenPage() {
  const router = useRouter();
  const { live } = useCore();
  const prepare = useCallback(
    (id: string) => {
      live.get(queries.getDoc(id));
      live.get(queries.database(id));
    },
    [live],
  );
  const open = useCallback(
    (id: string) => router.push({ pathname: "/d/[id]", params: { id } }),
    [router],
  );
  return { prepare, open };
}

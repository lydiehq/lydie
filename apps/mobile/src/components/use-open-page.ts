import { queries } from "@lydie/store";
import { useRouter } from "expo-router";

import { useCore } from "@/core/react";

// `prepare` on press-in starts reading the page, so it has its content when it slides in.
export function useOpenPage() {
  const router = useRouter();
  const { live } = useCore();
  const prepare = (id: string) => {
    live.get(queries.getDoc(id));
    live.get(queries.database(id));
  };
  const open = (id: string) => router.push({ pathname: "/d/[id]", params: { id } });
  return { prepare, open };
}

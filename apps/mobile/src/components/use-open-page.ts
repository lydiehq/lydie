import { queries } from "@lydie/store";
import { useRouter } from "expo-router";

import { useCore } from "@/core/react";

// `prepare` on press-in starts reading the page, so it has its content when it slides in.
export function useOpenPage() {
  const router = useRouter();
  const { live, hosted } = useCore();
  const prepare = (id: string) => {
    live.get(queries.getDoc(id));
    live.definition(id);
  };
  const hrefOf = (id: string, options: { isNew?: boolean } = {}) => ({
    pathname: hosted ? ("/cloud/[id]" as const) : ("/d/[id]" as const),
    params: { id, ...(options.isNew ? { new: "1" } : {}) },
  });
  const open = (id: string, options: { isNew?: boolean } = {}) => router.push(hrefOf(id, options));
  return { prepare, open, hrefOf };
}

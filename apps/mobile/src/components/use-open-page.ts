import { useRouter } from "expo-router";

import { markOpen } from "@/core/open-marks";
import { preparePage } from "@/core/prepare-page";
import { useCore } from "@/core/react";

// `prepare` on press-in starts reading the page, so it has its content when it slides in.
export function useOpenPage() {
  const router = useRouter();
  const core = useCore();
  const { hosted } = core;
  const prepare = (id: string) => {
    markOpen(id, "pressed");
    preparePage(core, id);
  };
  const hrefOf = (id: string, options: { isNew?: boolean } = {}) => ({
    pathname: hosted ? ("/cloud/[id]" as const) : ("/d/[id]" as const),
    params: { id, ...(options.isNew ? { new: "1" } : {}) },
  });
  const open = (id: string, options: { isNew?: boolean } = {}) => {
    // Not every way here begins with a press: a link in a text, a screen reader's action.
    preparePage(core, id);
    markOpen(id, "pushed");
    router.push(hrefOf(id, options));
  };
  return { prepare, open, hrefOf };
}

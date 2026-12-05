import type { Thread } from "@lydie/plugin-api";

// Edit threads are left over from earlier versions, which marked what an agent wrote. They are not
// comments and are never shown.
export const commentsOf = (threads: readonly Thread[]) => threads.filter((t) => t.kind !== "edit");

export { jumpList, RECENT_LIMIT, recordOpen } from "@lydie/contract";
export type { Opened } from "@lydie/contract";

// Where the pages opened on this device are kept, in the storage every plugin reads (`storage.shared`): Home
// writes it.
export const recentKey = (workspaceId: string) => `recent:${workspaceId}`;

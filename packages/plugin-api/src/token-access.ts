// What an API token or a connected app may do, in the words the settings use. "inbox": only add to the
// inbox and to collections set to take clips (inbox.capture), for a web clipper or an automation. It
// reads those collections' names and nothing else.
export const TOKEN_ACCESS = {
  write: { scopes: ["docs:read", "docs:write"], label: "Read and write" },
  read: { scopes: ["docs:read"], label: "Read only" },
  inbox: { scopes: ["inbox:write"], label: "Add to the inbox and clip collections" },
} as const;

export function accessLabel(scopes: readonly string[]): string {
  if (scopes.includes("docs:write")) return TOKEN_ACCESS.write.label;
  if (scopes.includes("docs:read")) return TOKEN_ACCESS.read.label;
  return TOKEN_ACCESS.inbox.label;
}

// Said when it is about to be ended.
export function lostAccess(scopes: readonly string[]): string {
  if (scopes.includes("docs:write")) return "It can no longer read or change your pages.";
  if (scopes.includes("docs:read")) return "It can no longer read your pages.";
  return "It can no longer add to your inbox or to collections that take clips.";
}

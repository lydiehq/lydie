export { appName } from "@lydie/contract";

// Those of `BotAvatar`'s brand marks (`@lydie/ui`) that an app is known by.
export type AppMark = "claude" | "cursor" | "windsurf" | "zed" | "gemini" | "opencode";

const APP_MARKS: Record<string, AppMark> = {
  "claude-code": "claude",
  "claude-ai": "claude",
  claude: "claude",
  "claude-desktop": "claude",
  cursor: "cursor",
  "cursor-vscode": "cursor",
  windsurf: "windsurf",
  zed: "zed",
  "gemini-cli": "gemini",
  opencode: "opencode",
};

// Settings → Activity filtered to these actors (`ActorRef`s): the settings overlay's `path` for
// its "activity" page, `by/<ref>/<ref>`. The path's parts are split on "/", so a ref keeps none.
export function activityPathFor(refs: readonly string[]): string {
  const parts = refs.slice(0, 100).map((ref) => ref.replaceAll("%", "%25").replaceAll("/", "%2F"));
  return ["by", ...parts].join("/");
}

export function actorsInActivityPath(path: string | null): string[] {
  const [head, ...parts] = path?.split("/") ?? [];
  if (head !== "by") return [];
  return parts.flatMap((part) => {
    try {
      const ref = decodeURIComponent(part);
      return ref ? [ref] : [];
    } catch {
      return [];
    }
  });
}

// The brand mark `BotAvatar` draws for an agent's app, when there is one.
export function appMark(app: string): AppMark | null {
  return APP_MARKS[app.toLowerCase()] ?? null;
}

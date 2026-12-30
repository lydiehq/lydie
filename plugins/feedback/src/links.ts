// Where feedback goes: bugs to GitHub issues, ideas to GitHub Discussions, anything else by email.
// Nothing is sent from the app: each link opens a form or a mail draft the person reads first.
// Only the app's version, shell, workspace kind and system are filled in, never content or names.

export const REPO_URL = "https://github.com/lydiehq/lydie";
export const IDEAS_URL = `${REPO_URL}/discussions/new?category=ideas`;
export const FEEDBACK_EMAIL = "contact@lydie.co";

export type FeedbackContext = {
  // `AboutInfo.version` and `.shell` ("web", "desktop"), when the shell says.
  version: string | null;
  shell: string | null;
  // `BackendInfo.mode`.
  mode: "local" | "synced";
  userAgent: string;
};

// "macOS", "Windows", ... from a user agent; null when it says nothing we know.
export function systemName(userAgent: string): string | null {
  if (/iPhone|iPad|iPod/.test(userAgent)) return "iOS";
  if (/Android/.test(userAgent)) return "Android";
  if (/Mac OS X|Macintosh/.test(userAgent)) return "macOS";
  if (/Windows/.test(userAgent)) return "Windows";
  if (/CrOS/.test(userAgent)) return "ChromeOS";
  if (/Linux/.test(userAgent)) return "Linux";
  return null;
}

// Order matters: Edge and Opera say Chrome too, and Chrome says Safari.
export function browserName(userAgent: string): string | null {
  if (/Edg\//.test(userAgent)) return "Edge";
  if (/OPR\//.test(userAgent)) return "Opera";
  if (/Firefox\//.test(userAgent)) return "Firefox";
  if (/Chrome\//.test(userAgent)) return "Chrome";
  if (/Safari\//.test(userAgent)) return "Safari";
  return null;
}

// One line: "desktop, macOS, folder" or "web, Firefox on Linux, cloud".
export function describeEnvironment(context: FeedbackContext): string {
  const system = systemName(context.userAgent);
  const parts: string[] = [];
  if (context.shell === "web") {
    parts.push("web");
    const where = [browserName(context.userAgent), system].filter(Boolean).join(" on ");
    if (where) parts.push(where);
  } else {
    if (context.shell) parts.push(context.shell);
    if (system) parts.push(system);
  }
  if (context.mode === "synced") parts.push("cloud");
  else parts.push(context.shell === "desktop" ? "folder" : "browser");
  return parts.join(", ");
}

// A new issue from `.github/ISSUE_TEMPLATE/bug_report.yml` with its version and environment
// fields filled in (an issue form takes its fields' ids as query parameters).
export function bugReportUrl(context: FeedbackContext): string {
  const params = new URLSearchParams({ template: "bug_report.yml" });
  if (context.version) params.set("version", context.version);
  params.set("environment", describeEnvironment(context));
  return `${REPO_URL}/issues/new?${params}`;
}

export function emailUrl(context: FeedbackContext): string {
  const app = context.version ? `Lydie ${context.version}` : "Lydie";
  const body = `\n\n--\n${app}, ${describeEnvironment(context)}`;
  // encodeURIComponent, not URLSearchParams: mail apps show a "+" as a plus, not a space.
  const subject = encodeURIComponent("Feedback on Lydie");
  return `mailto:${FEEDBACK_EMAIL}?subject=${subject}&body=${encodeURIComponent(body)}`;
}

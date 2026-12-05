// How a turn's work reads to a person: a label per tool call, and a line for the whole turn.
import type { ChatState, ChatTool } from "@lydie/plugin-api/hosted";

// Lydie's own tools, in the words of what they do to the workspace, with the title of what they
// act on when it is known (`title`: the page a call names by id). Anything else keeps the title
// its agent gave it.
export function toolLabel(
  tool: Pick<ChatTool, "name" | "title" | "subject">,
  title: string | null = null,
): string {
  const named = (verb: string, name: string | null) => (name ? `${verb} “${name}”` : verb);
  const { subject } = tool;
  switch (tool.name) {
    case "create_doc":
      return named("Writing", subject);
    case "update_doc":
      return named("Editing", title ?? subject);
    case "fetch_doc":
      return named("Reading", title);
    case "search":
      return subject ? `Searching for “${subject}”` : "Searching your notes";
    case "list_docs":
      return "Looking through your notes";
    case "add_to_inbox":
      return "Adding to the inbox";
    case "create_database":
      return named("Setting up", subject);
    case "get_database":
    case "list_databases":
    case "query_database":
      return named("Reading", title);
    case "write_database_rows":
    case "change_database_schema":
    case "change_database_views":
      return named("Updating", title);
    case "create_thread":
    case "reply_to_thread":
    case "resolve_thread":
      return "Leaving a note";
    case "list_activity":
    case "list_session_changes":
      return "Checking what changed";
    case "undo_session":
      return "Undoing its changes";
    case "whoami":
      return "Getting its bearings";
    case "ToolSearch":
      return "Finding its tools";
    default:
      return tool.title;
  }
}

// The step the agent is on right now, if it is on one.
export function runningTool(state: Pick<ChatState, "tools">): ChatTool | null {
  const latest = state.tools.at(-1);
  // A step that is over is no longer what it is doing: it is thinking about the next one, or
  // about what to say.
  return latest && (latest.status === "pending" || latest.status === "in_progress") ? latest : null;
}

// What the agent is doing right now, for the one line shown while it works. `title`: the page
// its running step names, when known.
export function workingLabel(state: ChatState, agent: string, title: string | null = null): string {
  if (state.status === "starting") return `Starting ${agent}`;
  if (state.status === "waiting") return `${agent} is waiting for you`;
  const running = runningTool(state);
  return running ? toolLabel(running, title) : "Thinking";
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

// "Worked for 14 s · 5 steps": the turn's work, once it is over.
export function workedLabel(state: Pick<ChatState, "tools" | "turn">): string {
  const steps = state.tools.length;
  const count = steps === 1 ? "1 step" : `${steps} steps`;
  const { turn } = state;
  if (!turn || turn.endedAt === null) return `Working · ${count}`;
  return `Worked for ${formatDuration(turn.endedAt - turn.startedAt)} · ${count}`;
}

export const PAGE_CHANGE_LABELS = {
  created: "Wrote",
  edited: "Edited",
  trashed: "Moved to the trash",
} as const;

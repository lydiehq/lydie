// How a turn's work reads to a person: a label per tool call, and a line for the whole turn.
import type { ChatState, ChatTool } from "@lydie/plugin-api/hosted";

const quoted = (subject: string | null, otherwise: string) =>
  subject ? `“${subject}”` : otherwise;

// Lydie's own tools, in the words of what they do to the workspace. Anything else keeps the
// title its agent gave it.
export function toolLabel(tool: Pick<ChatTool, "name" | "title" | "subject">): string {
  const { subject } = tool;
  switch (tool.name) {
    case "create_doc":
      return `Writing ${quoted(subject, "a page")}`;
    case "update_doc":
      return `Editing ${quoted(subject, "a page")}`;
    case "fetch_doc":
      return "Reading a page";
    case "search":
      return subject ? `Searching for “${subject}”` : "Searching your notes";
    case "list_docs":
      return "Looking through your pages";
    case "add_to_inbox":
      return "Adding to the inbox";
    case "create_database":
      return `Making ${quoted(subject, "a collection")}`;
    case "get_database":
    case "list_databases":
    case "query_database":
      return "Reading a collection";
    case "write_database_rows":
    case "change_database_schema":
    case "change_database_views":
      return "Updating a collection";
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

// What the agent is doing right now, for the one line shown while it works.
export function workingLabel(state: ChatState, agent: string): string {
  if (state.status === "starting") return `Starting ${agent}`;
  if (state.status === "waiting") return `${agent} is waiting for you`;
  const latest = state.tools.at(-1);
  // A step that is over is no longer what it is doing: it is thinking about the next one, or
  // about what to say.
  const running = latest && (latest.status === "pending" || latest.status === "in_progress");
  return running ? toolLabel(latest) : "Thinking";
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

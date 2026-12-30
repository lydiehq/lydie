// What the tools around the text ask of the native editor. The WebView's editor has none of it.
import type { FindRequest, FindStatus } from "@lydie/plume";

export type EditorTools = {
  // An engine command. False when it changed nothing or the engine has none of that name.
  run(command: string, args?: Record<string, unknown> | null): Promise<boolean>;
  find(request: FindRequest): Promise<void>;
};

// How a find is going; null once there is none, also when the page's text was opened anew.
export type FindReport = Pick<FindStatus, "query" | "count" | "current"> | null;

export function toolsOf(editor: object | null): EditorTools | null {
  return editor && "run" in editor && "find" in editor ? (editor as EditorTools) : null;
}

import { normalizeKey } from "@lydie/plume";

export type KeyLike = Pick<
  KeyboardEvent,
  "key" | "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey"
>;

const ALIASES: Record<string, string> = {
  " ": "Space",
  Spacebar: "Space",
  Esc: "Escape",
  Left: "ArrowLeft",
  Right: "ArrowRight",
  Up: "ArrowUp",
  Down: "ArrowDown",
  Del: "Delete",
};

// The layout-independent key: what Option-c (ç) on macOS or Shift-7 (&) was pressed on.
function physical(code: string): string | null {
  const match = /^(?:Key([A-Z])|Digit(\d))$/.exec(code);
  return match ? (match[1]?.toLowerCase() ?? match[2]!) : null;
}

// The names a keydown may be bound under, in Plume's normalized form, tried in order. The
// order is prosemirror-keymap's, so keymaps written for it find the same command.
export function keyNames(event: KeyLike, mac: boolean): string[] {
  const key = ALIASES[event.key] ?? event.key;
  const char = [...key].length === 1;
  const named = (base: string, shift: boolean) =>
    normalizeKey(
      `${event.altKey ? "Alt-" : ""}${event.ctrlKey ? "Ctrl-" : ""}${event.metaKey ? "Meta-" : ""}${shift ? "Shift-" : ""}${base}`,
      mac,
    );
  const names = [named(key, event.shiftKey)];
  // A character already says Shift was down ("&", "B").
  if (char && event.shiftKey) names.push(named(key, false));
  // Ctrl-Alt is AltGr on Windows and Linux layouts: the character typed is what was meant.
  const altGraph = !mac && event.ctrlKey && event.altKey;
  if ((char || key === "Dead") && (event.altKey || event.ctrlKey || event.metaKey) && !altGraph) {
    const base = physical(event.code);
    if (base) names.push(named(base, event.shiftKey));
  }
  return [...new Set(names)];
}

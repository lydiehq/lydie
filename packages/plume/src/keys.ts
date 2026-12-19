// Key names as in prosemirror-keymap ("Mod-b", "Shift-Enter"), so keymaps carry over.
export function normalizeKey(name: string, mac: boolean): string {
  const parts = name.split(/-(?!$)/);
  let key = parts[parts.length - 1]!;
  if (key === "Space") key = " ";
  if (key.length === 1) key = key.toLowerCase();
  let alt = false;
  let ctrl = false;
  let meta = false;
  let shift = false;
  for (const modifier of parts.slice(0, -1)) {
    if (/^(cmd|meta|m)$/i.test(modifier)) meta = true;
    else if (/^a(lt)?$/i.test(modifier)) alt = true;
    else if (/^(c|ctrl|control)$/i.test(modifier)) ctrl = true;
    else if (/^s(hift)?$/i.test(modifier)) shift = true;
    else if (/^mod$/i.test(modifier)) {
      if (mac) meta = true;
      else ctrl = true;
    } else throw new Error(`plume: unknown modifier "${modifier}" in "${name}"`);
  }
  return `${alt ? "Alt-" : ""}${ctrl ? "Ctrl-" : ""}${meta ? "Meta-" : ""}${shift ? "Shift-" : ""}${key}`;
}

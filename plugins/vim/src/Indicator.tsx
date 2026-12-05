import { useEditorState } from "@lydie/plugin-api/editor";
import type { Editor } from "@lydie/plugin-api/editor";

import { modeOf, vimKey } from "./vim.ts";
import type { Mode } from "./vim.ts";

const LABELS: Record<Mode, string> = {
  normal: "NORMAL",
  insert: "INSERT",
  visual: "VISUAL",
  "visual-line": "V-LINE",
};

// The mode, and the keys of a command not finished yet, at the bottom of the page.
export function Indicator({ editor }: { editor: Editor }) {
  const shown = useEditorState({
    editor,
    selector: ({ editor }) => {
      const { state } = editor;
      if (!editor.isEditable || !vimKey.getState(state)) return null;
      return `${modeOf(state)} ${vimKey.getState(state)?.pending ?? ""}`;
    },
  });
  if (!shown) return null;
  const [mode, pending] = shown.split(" ") as [Mode, string];
  return (
    // Sticks to the bottom of the scroll container without taking room in it.
    <div className="pointer-events-none sticky bottom-0 z-20 h-0 shrink-0">
      <output
        aria-label="Vim mode"
        data-testid="vim-mode"
        className="absolute right-3 bottom-3 flex items-center gap-2 rounded-md bg-elevated px-2 py-1 font-mono text-[11px] leading-none text-gray-600 shadow-popover"
      >
        {pending && <span className="text-gray-900">{pending}</span>}
        <span className={mode === "normal" ? "" : "text-blue-700"}>{LABELS[mode]}</span>
      </output>
    </div>
  );
}

import { ContributionBoundary, useContributions } from "@lydie/plugin-api";
import type { Editor, JSONContent } from "@lydie/plugin-api";
import { LydieEditor } from "@lydie/plugin-api/editor";
import { useState } from "react";

type Props = {
  // Read when the editor is made.
  initial: JSONContent | null;
  placeholder: string;
  onChange: (content: JSONContent, empty: boolean) => void;
  onEditor: (editor: Editor) => void;
};

// The page editor at the size of a note: text styles, lists, to-dos, headings and links as typed
// or pasted, and what plugins add to any editor (`@`). No `/` menu, block handles or page links'
// popovers: those belong to a page.
export function CaptureEditor({ initial, placeholder, onChange, onEditor }: Props) {
  const contributions = useContributions("editor").filter((c) => c.anywhere);
  const [extensions] = useState(() => contributions.flatMap((c) => c.extensions?.() ?? []));
  const [content] = useState(() => initial ?? undefined);
  const [editor, setEditor] = useState<Editor | null>(null);
  return (
    <>
      <LydieEditor
        aria-label="Capture"
        {...(content ? { content } : {})}
        autofocus="end"
        placeholder={placeholder}
        extensions={extensions}
        fullWidth
        className="max-h-72 min-h-22 overflow-y-auto [--editor-font-size:14px] [--page-pad:0.25rem]"
        onCreate={(created) => {
          setEditor(created);
          onEditor(created);
        }}
        onUpdate={(json, updated) => onChange(json, updated.isEmpty)}
      />
      {editor &&
        !editor.isDestroyed &&
        contributions.map((c, i) =>
          c.overlay ? (
            <ContributionBoundary key={`${c.pluginId}:${i}`} pluginId={c.pluginId} fallback={null}>
              <c.overlay editor={editor} docId="" tabId={null} />
            </ContributionBoundary>
          ) : null,
        )}
    </>
  );
}

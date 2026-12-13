// A sheet's name, in its bar of views: a sheet's page has no page head (title, icon, cover,
// description), so the grid gets the window. Renamed on Enter or when focus leaves; Escape
// puts the name back.
import { useApp, useOps, useQuerySelect, useTab, useTabStateSnapshot } from "@lydie/plugin-api";
import { focusRingInsetClass } from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";

const clean = (text: string) => text.trim().replace(/\s+/g, " ");

export function SheetTitle({ id }: { id: string }) {
  const app = useApp();
  const ops = useOps();
  const tab = useTab();
  const readTabState = useTabStateSnapshot();
  const title = useQuerySelect("doc.get", { id }, (s) => s.data[0]?.document.title ?? "");
  const [draft, setDraft] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

  // A new sheet opens with its name selected, so typing names it ("New sheet" sets `focusTitle`).
  const wanted = tab?.isActive === true && readTabState("focusTitle") === true && title !== "";
  // The request stays until the field is left: the bar can mount twice while the sheet loads, and
  // a field that was removed gave no blur.
  useEffect(() => {
    if (!wanted) return;
    field.current?.focus();
    field.current?.select();
  }, [wanted]);

  const commit = () => {
    if (tab && readTabState("focusTitle") === true) app.setTabState(tab.id, { focusTitle: null });
    const next = draft === null ? null : clean(draft);
    setDraft(null);
    if (!next || next === title) return;
    void ops.doc.rename({ id, title: next }).catch((error: unknown) =>
      app.notify({
        title: "Could not rename the sheet",
        description: error instanceof Error ? error.message : String(error),
        kind: "error",
      }),
    );
  };

  return (
    // A plain input, not the shared TextField: it reads as the bar's heading, as wide as the name.
    <input
      ref={field}
      aria-label="Sheet name"
      data-testid="sheet-title"
      value={draft ?? title}
      placeholder="Untitled sheet"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        else if (event.key === "Escape") {
          setDraft(null);
          // After the name is back, so the blur commits nothing.
          const el = event.currentTarget;
          requestAnimationFrame(() => el.blur());
        }
        // The screen's own keys (F: filter) are not for a name being typed.
        event.stopPropagation();
      }}
      className={`-ml-1.5 h-7 max-w-64 min-w-12 shrink-0 rounded-md bg-transparent px-1.5 text-sm font-semibold text-gray-950 [field-sizing:content] placeholder:text-gray-400 hover:bg-gray-950/5 ${focusRingInsetClass}`}
    />
  );
}

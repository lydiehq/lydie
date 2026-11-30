// A collection's name at the left of its bar of views while the page's head is folded away (the
// views were scrolled down): what the title was, in the bar's size, as a sheet's name is
// (`SheetTitle.tsx`). Pressing it unfolds the head. It grows out of nothing as the head folds
// (a grid column from 0fr to 1fr, the head's timing) and shrinks back as it unfolds.
import { DocIcon, DOCUMENT_HEAD_TRANSITION, pageIconOf, useQuerySelect } from "@lydie/plugin-api";
import { Button } from "@lydie/plugin-api/ui";

export function FoldedTitle({
  id,
  folded,
  onUnfold,
}: {
  id: string;
  folded: boolean;
  onUnfold: () => void;
}) {
  const title = useQuerySelect("doc.get", { id }, (s) => s.data[0]?.document.title || "Untitled");
  const icon = useQuerySelect("doc.get", { id }, (s) => pageIconOf(s.data[0]?.document.properties));
  return (
    // `-mr-2` takes back the bar's gap while the column is shut; open, the room is inside it.
    <div
      inert={!folded || undefined}
      data-testid="folded-title"
      data-folded={folded || undefined}
      className={`-mr-2 grid shrink-0 self-end transition-[grid-template-columns,opacity] ${DOCUMENT_HEAD_TRANSITION} ${folded ? "grid-cols-[1fr] opacity-100" : "grid-cols-[0fr] opacity-0"}`}
    >
      <div className="flex min-w-0 items-center gap-2 overflow-hidden pr-2 pb-2">
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={!folded}
          tooltip="Show the title and description"
          onPress={onUnfold}
          className="-ml-1.5 h-7 max-w-64 min-w-0 gap-1.5 px-1.5 text-sm font-semibold text-gray-950"
        >
          <DocIcon id={id} properties={icon ? { icon } : null} className="size-4 shrink-0" />
          <span className="truncate">{title}</span>
        </Button>
        <span aria-hidden className="h-4 w-px shrink-0 bg-gray-950/10" />
      </div>
    </div>
  );
}

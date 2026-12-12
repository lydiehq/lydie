// A collection's name at the left of its bar of views while the title is scrolled away (the bar is
// pinned): what the title was, in the bar's size, as a sheet's name is (`SheetTitle.tsx`). Pressing
// it scrolls back up to the title. It grows out of nothing as the bar is pinned (a grid column from
// 0fr to 1fr) and shrinks back; the bar contains the layout that takes.
import { DocIcon, pageIconOf, useQuerySelect } from "@lydie/plugin-api";
import { Button } from "@lydie/plugin-api/ui";

export function FoldedTitle({
  id,
  pinned,
  onPress,
}: {
  id: string;
  pinned: boolean;
  onPress: () => void;
}) {
  const title = useQuerySelect("doc.get", { id }, (s) => s.data[0]?.document.title || "Untitled");
  const icon = useQuerySelect("doc.get", { id }, (s) => pageIconOf(s.data[0]?.document.properties));
  return (
    // Shut, it takes no room: the column is 0 wide (its padding is a level down, as it cannot get
    // narrower than its own) and the margins take back the bar's 8px gap. Open, the icon is on the
    // page's column and the button's fill reaches out past it.
    <div
      inert={!pinned || undefined}
      data-testid="folded-title"
      data-pinned={pinned || undefined}
      className={`-mr-0.5 -ml-1.5 grid shrink-0 self-end transition-[grid-template-columns,opacity] duration-200 ease-out motion-reduce:transition-none ${pinned ? "grid-cols-[1fr] opacity-100" : "grid-cols-[0fr] opacity-0"}`}
    >
      <div className="min-w-0 overflow-hidden">
        <div className="flex items-center gap-2 pr-2.5 pb-2">
          <Button
            variant="ghost"
            size="xs"
            tooltip="Back to the top"
            onPress={onPress}
            className="h-7 max-w-64 min-w-0 gap-1.5 px-1.5 text-sm font-semibold text-gray-950"
          >
            <DocIcon id={id} properties={icon ? { icon } : null} className="size-4 shrink-0" />
            <span className="truncate">{title}</span>
          </Button>
          <span aria-hidden className="h-4 w-px shrink-0 bg-gray-950/10" />
        </div>
      </div>
    </div>
  );
}

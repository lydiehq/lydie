import type { CSSProperties } from "react";
import { ListBox, ListBoxItem } from "react-aria-components";

export type Swatch = {
  id: string;
  name: string;
  // How it is painted: a background class, a style, or both.
  className?: string | undefined;
  style?: CSSProperties | undefined;
};

export type SwatchGridProps = {
  "aria-label": string;
  items: readonly Swatch[];
  columns: number;
  // The chosen one's id, when it is in this grid.
  value: string | null;
  onPick: (id: string) => void;
  // Focus starts on the chosen swatch, or the first.
  autoFocus?: boolean;
  // A swatch's height.
  itemClassName?: string;
};

// Colours, gradients or pictures to pick from, as tiles in rows. A React Aria grid ListBox: the
// arrow keys move through the tiles as laid out, Enter or a press picks.
export function SwatchGrid({
  items,
  columns,
  value,
  onPick,
  autoFocus = false,
  itemClassName = "h-9",
  ...props
}: SwatchGridProps) {
  return (
    <ListBox
      aria-label={props["aria-label"]}
      layout="grid"
      autoFocus={autoFocus}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={value === null ? [] : [value]}
      onSelectionChange={(keys) => {
        if (keys === "all") return;
        const [key] = keys;
        if (key !== undefined) onPick(String(key));
      }}
      className="grid gap-1.5 outline-none"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {items.map((item) => (
        <ListBoxItem
          key={item.id}
          id={item.id}
          textValue={item.name}
          aria-label={item.name}
          className={`cursor-default rounded-md outline-offset-2 outline-solid outline-0 outline-gray-800 ring-1 ring-gray-950/10 ring-inset transition-opacity hover:opacity-85 selected:outline-2 data-focus-visible:outline-2 data-focus-visible:outline-blue-600 ${itemClassName} ${item.className ?? ""}`}
          style={item.style ?? {}}
        >
          {/* The name on hover too. */}
          <span title={item.name} className="block size-full" />
        </ListBoxItem>
      ))}
    </ListBox>
  );
}

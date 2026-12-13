import { ListBoxItem as AriaListBoxItem, type ListBoxItemProps } from "react-aria-components";

import { composeTailwindRenderProps } from "./utils";

export { Autocomplete } from "react-aria-components";
export type { AutocompleteProps } from "react-aria-components";

// A row of an Autocomplete's ListBox, laid out by the caller. Hover does not move the arrow keys'
// highlight, so it is the fainter tint: two rows never look chosen.
export function AutocompleteItem(props: ListBoxItemProps) {
  return (
    <AriaListBoxItem
      {...props}
      className={composeTailwindRenderProps(
        props.className,
        "cursor-default rounded-lg outline-none hover:bg-gray-950/3 data-focused:bg-gray-950/6",
      )}
    />
  );
}

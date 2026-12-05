import { Tab } from "react-aria-components";
import type { TabProps } from "react-aria-components";

import { focusRingClass } from "./utils";

// A tab at the top of a picker's popover (the icon picker's, the cover picker's): smaller and
// quieter than `Tab`, so it fits beside a small button.
export function PickerTab(props: Omit<TabProps, "className">) {
  return (
    <Tab
      {...props}
      className={`cursor-default rounded-md px-2 py-1 text-sm font-medium text-gray-500 hover:text-gray-800 selected:bg-gray-950/5 selected:text-gray-900 ${focusRingClass}`}
    />
  );
}

import {
  composeRenderProps,
  ListBox as AriaListBox,
  ListBoxItem as AriaListBoxItem,
  type ListBoxItemProps,
  type ListBoxProps as AriaListBoxProps,
} from "react-aria-components";
import { tv } from "tailwind-variants";

import { CheckRegular } from "../icons/mingcute";
import { compose, composeTailwindRenderProps, focusRing } from "./utils";

interface ListBoxProps<T> extends Omit<AriaListBoxProps<T>, "layout" | "orientation"> {}

export function ListBox<T extends object>({ children, ...props }: ListBoxProps<T>) {
  return (
    <AriaListBox
      {...props}
      className={composeTailwindRenderProps(
        props.className,
        "outline-none max-h-[inherit] overflow-auto p-1 bg-surface",
      )}
    >
      {children}
    </AriaListBox>
  );
}

export function ListBoxItem(props: ListBoxItemProps) {
  let textValue =
    props.textValue || (typeof props.children === "string" ? props.children : undefined);
  return (
    <AriaListBoxItem
      {...props}
      textValue={textValue}
      className={compose(dropdownItemStyles, focusRing)}
    >
      {composeRenderProps(props.children, (children, { selectionMode, isSelected }) => (
        <>
          {selectionMode !== "none" && (
            <span className="flex items-center w-4">
              {isSelected && <CheckRegular aria-hidden className="w-4 h-4" />}
            </span>
          )}
          <span className="flex items-center flex-1 truncate group-selected:font-semibold text-sm font-normal text-gray-800">
            {children}
          </span>
        </>
      ))}
    </AriaListBoxItem>
  );
}

export const dropdownItemStyles = tv({
  base: "group flex items-center gap-4 cursor-default select-none py-1 pl-2 pr-1 rounded-md outline-none text-sm forced-color-adjust-none",
  variants: {
    isDisabled: {
      false: "text-gray-900",
      true: "text-gray-300 forced-colors:text-[GrayText]",
    },
    // An overlay, not a gray step: gray-100 is darker than `elevated` in dark mode and vanished.
    isFocused: {
      true: "bg-gray-950/6",
    },
  },
});

export function DropdownItem(props: ListBoxItemProps) {
  let textValue =
    props.textValue || (typeof props.children === "string" ? props.children : undefined);
  return (
    <AriaListBoxItem {...props} textValue={textValue} className={dropdownItemStyles}>
      {composeRenderProps(props.children, (children, { selectionMode, isSelected }) => (
        <>
          {selectionMode !== "none" && (
            <span className="flex items-center w-4">
              {isSelected && <CheckRegular aria-hidden className="w-4 h-4" />}
            </span>
          )}
          <span className="flex items-center flex-1 truncate group-selected:font-semibold text-sm font-normal text-gray-800">
            {children}
          </span>
        </>
      ))}
    </AriaListBoxItem>
  );
}

// The title of a section in a menu or dropdown: sticky while its items scroll under it.
export const sectionHeaderClass =
  "text-xs font-medium text-gray-500 py-1 truncate sticky -top-[5px] -mt-px -mx-1 z-10 bg-elevated px-3 [&+*]:mt-1";

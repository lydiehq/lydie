import clsx from "clsx";
import type { ComponentProps, ReactElement } from "react";

import { WithTooltip } from "../components/Tooltip";
import { AddRegular, DotsVerticalRegular } from "../icons/mingcute";

type Props = {
  // The block's short type (a heading's "H2"), shown in place of the grip until the pointer is
  // on the handle, so the gutter holds one thing at a time.
  label?: string;
};

// The block drag handle from v1's Editor.tsx.
export function DragHandleGrip({ label }: Props) {
  return (
    <div className="group/handle flex h-6 min-w-6 cursor-grab items-center justify-center rounded-md px-1 text-gray-400 hover:bg-gray-950/5 hover:text-gray-600 active:cursor-grabbing active:bg-gray-950/8">
      {label && (
        <span
          className="font-mono text-xs font-medium group-hover/handle:hidden"
          aria-hidden="true"
        >
          {label}
        </span>
      )}
      {/* MingCute's "dots-vertical" is three columns of two; turned, it is the usual 2 × 3 grip. */}
      <DotsVerticalRegular
        className={clsx("rotate-90", label ? "hidden size-4 group-hover/handle:block" : "size-4")}
        aria-hidden="true"
      />
    </div>
  );
}

// Notion's `+` beside the grip, for `@lydie/editor`'s `addBlockButton`.
export function AddBlockGlyph() {
  return (
    <span className="flex size-6 cursor-pointer items-center justify-center rounded-md text-gray-400 hover:bg-gray-950/5 hover:text-gray-600 active:bg-gray-950/8">
      <AddRegular className="size-4" aria-hidden="true" />
    </span>
  );
}

type HintProps = {
  trigger: ReactElement;
  hints: readonly { action: string; result: string }[];
};

// The tooltip on the block handle's buttons, Notion's "Drag to move" over "Click to open menu";
// fills `@lydie/editor`'s `renderHandleHint`.
export function BlockHandleHint({ trigger, hints }: HintProps) {
  return (
    <WithTooltip
      placement="bottom"
      offset={6}
      label={
        <span className="flex flex-col py-0.5">
          {hints.map((hint) => (
            <span key={hint.action} className="text-white/60">
              <span className="font-medium text-white">{hint.action}</span> {hint.result}
            </span>
          ))}
        </span>
      }
    >
      {/* A plain element with a button role and tabIndex, as Focusable needs; its types expect
          react-aria's own element props. */}
      {trigger as ComponentProps<typeof WithTooltip>["children"]}
    </WithTooltip>
  );
}

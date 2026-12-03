// "New collection": a blank one or one of the starters. Blank has the focus, so Enter makes what
// the command made before there were starters.
import { Dialog, Heading, Modal } from "@lydie/plugin-api/ui";

import type { Starter } from "./starters.ts";
import { MenuButtonItem } from "./ui.tsx";
import { VIEW_DRAWINGS } from "./view-drawings.ts";

export type StarterPickerProps = {
  starters: readonly Starter[];
  onPick: (starter: Starter) => void;
};

export default function StarterPicker({ close, props }: { close: () => void; props: unknown }) {
  const { starters, onPick } = props as StarterPickerProps;
  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="xl">
      <Dialog aria-label="New collection" className="flex flex-col gap-2 p-3">
        <Heading slot="title" className="px-2 pt-1.5 text-base font-medium text-gray-900">
          New collection
        </Heading>
        <div className="grid gap-1 sm:grid-cols-2">
          {starters.map((starter, i) => {
            const Drawing = VIEW_DRAWINGS[starter.drawing];
            return (
              <MenuButtonItem
                key={starter.id}
                autoFocus={i === 0}
                onPress={() => {
                  close();
                  onPick(starter);
                }}
              >
                <span className="flex h-12 w-14 shrink-0 items-center justify-center">
                  <Drawing size="xs" />
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium text-gray-900">{starter.name}</span>
                  <span className="text-xs whitespace-normal text-gray-500">
                    {starter.description}
                  </span>
                </span>
              </MenuButtonItem>
            );
          })}
        </div>
      </Dialog>
    </Modal>
  );
}

import type { PropertyLike } from "@lydie/contract/collection";
// A button property on one page (table cell, card, list, the page's properties): pressing it runs
// the button's actions on that page with `database.pressButton`, one undo step. PropertyValueView
// is display only and knows no row, so this is its own component.
import { Button, FlashRegular } from "@lydie/ui";
import { useState } from "react";
import type { SyntheticEvent } from "react";

import { useApp } from "../react.tsx";

type Props = {
  property: PropertyLike;
  rowId: string;
  // Read-only pages (hosted view or comment access) show it disabled.
  isDisabled?: boolean;
};

// Keeps the press to the button: a table cell would start editing or selecting, a card dragging.
const stop = (event: SyntheticEvent) => event.stopPropagation();

export function buttonLabel(property: Pick<PropertyLike, "name" | "config">): string {
  return property.config.button?.label?.trim() || property.name;
}

export function ButtonValue({ property, rowId, isDisabled = false }: Props) {
  const app = useApp();
  const [pending, setPending] = useState(false);
  const label = buttonLabel(property);
  const empty = (property.config.button?.actions.length ?? 0) === 0;
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- only keeps the button's own events from the cell, card or row around it
    <span
      className="inline-flex min-w-0"
      onPointerDown={stop}
      onMouseDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") event.stopPropagation();
      }}
    >
      <Button
        variant="secondary"
        size="xs"
        className="max-w-full"
        data-testid="button-value"
        isDisabled={isDisabled || empty}
        isPending={pending}
        tooltip={empty ? "This button does nothing yet" : false}
        onPress={() => {
          setPending(true);
          app.backend.ops.database
            .pressButton({ propertyId: property.id, rowId }, { label, scope: app.historyScope() })
            .catch((error: unknown) =>
              app.notify({
                title: `"${label}" did not run`,
                description: error instanceof Error ? error.message : String(error),
                kind: "error",
              }),
            )
            .finally(() => setPending(false));
        }}
      >
        <FlashRegular data-icon="inline-start" className="text-gray-500" />
        <span className="truncate">{label}</span>
      </Button>
    </span>
  );
}

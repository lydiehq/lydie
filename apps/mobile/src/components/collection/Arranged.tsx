import type { ViewOptionsArranged } from "@lydie/contract/screens";

import { ArrangeRow } from "@/components/collection/ArrangeRow";
import { TYPE_SYMBOLS } from "@/components/collection/symbols";

type Props = {
  entries: readonly ViewOptionsArranged[];
  onShow: (id: string, shown: boolean) => void;
  onStep: (id: string, by: "up" | "down") => void;
};

// What shows of a view and in which order: its properties, or its groups.
export function Arranged({ entries, onShow, onStep }: Props) {
  return entries.map(({ id, label, type, shown, canToggle, canMoveUp, canMoveDown }) => (
    <ArrangeRow
      key={id}
      label={label}
      icon={type ? TYPE_SYMBOLS[type] : undefined}
      shown={shown}
      onShow={canToggle ? (on) => onShow(id, on) : undefined}
      onUp={canMoveUp ? () => onStep(id, "up") : undefined}
      onDown={canMoveDown ? () => onStep(id, "down") : undefined}
    />
  ));
}

import { BLOCK_ACTIONS, TURN_INTO } from "@/core/insert-menu";

import { ACTION_SYMBOLS, blockSymbol } from "./symbols";
import { Tiles } from "./Tiles";
import { ToolsPanel } from "./ToolsPanel";

type Props = {
  // The kind of block the caret is in.
  current: string;
  onRun: (command: string, args: Record<string, unknown> | null) => void;
  onClose: () => void;
};

// What can be done with the block the caret is in.
export function BlockPanel({ current, onRun, onClose }: Props) {
  return (
    <ToolsPanel label="Block" onClose={onClose}>
      <Tiles
        title="Block"
        tiles={BLOCK_ACTIONS.map(({ id, label, command, args, stays }) => ({
          id,
          label,
          icon: ACTION_SYMBOLS[id],
          onPress: () => {
            onRun(command, args);
            if (!stays) onClose();
          },
        }))}
      />
      <Tiles
        title="Turn into"
        tiles={TURN_INTO.map(({ id, label }) => ({
          id,
          label,
          icon: blockSymbol(id),
          selected: id === current,
          onPress: () => {
            onRun("turnInto", { type: id });
            onClose();
          },
        }))}
      />
    </ToolsPanel>
  );
}

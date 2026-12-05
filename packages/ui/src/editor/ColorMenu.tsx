import { clsx } from "clsx";
import type { CSSProperties } from "react";
import { MenuTrigger } from "react-aria-components";

import { Button } from "../components/Button";
import { Menu, MenuItem, MenuSection } from "../components/Menu";
import type { Hotkeys } from "../components/Tooltip";
import type { ColorMenuOption } from "./types";

type Props = {
  text: ColorMenuOption[];
  background: ColorMenuOption[];
  // Notion's "Last used": the colour Mod-Shift-H applies.
  lastUsed?: ColorMenuOption | null;
  onSelect: (option: ColorMenuOption) => void;
  // Keys shown in the trigger's tooltip.
  hotkeys?: Hotkeys;
};

// The document colour tokens (editor-content.css). A null colour is the default.
function swatchStyle({ kind, color }: ColorMenuOption): CSSProperties {
  if (!color) return {};
  return kind === "text"
    ? { color: `var(--doc-text-${color})` }
    : { backgroundColor: `var(--doc-highlight-${color})` };
}

function Swatch({ option }: { option: ColorMenuOption }) {
  return (
    <span
      aria-hidden
      style={swatchStyle(option)}
      className={clsx(
        "flex size-[18px] items-center justify-center rounded-[4px] text-[12px] font-medium ring-1 ring-gray-950/10",
        !(option.kind === "text" && option.color) && "text-gray-800",
      )}
    >
      A
    </span>
  );
}

function selected(options: ColorMenuOption[]): string[] {
  return options.filter((option) => option.isActive).map((option) => option.id);
}

// Notion's colour menu in the selection toolbar: an "A" that shows the selection's colours, and a
// menu of text colours and background colours, the current ones checked.
export function ColorMenu({ text, background, lastUsed, onSelect, hotkeys }: Props) {
  const byId = new Map([...text, ...background].map((option) => [option.id, option]));
  const activeText = text.find((option) => option.isActive && option.color);
  const activeBackground = background.find((option) => option.isActive && option.color);
  const select = (key: string | number) => {
    const option = key === "last-used" ? lastUsed : byId.get(String(key));
    if (option) onSelect(option);
  };
  return (
    <MenuTrigger>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Colour"
        tooltipOptions={{ placement: "bottom", hotkeys }}
      >
        <span
          aria-hidden
          style={{
            ...(activeText ? swatchStyle(activeText) : {}),
            ...(activeBackground ? swatchStyle(activeBackground) : {}),
          }}
          className="flex size-[18px] items-center justify-center rounded-[4px] text-[14px] font-medium"
        >
          A
        </span>
      </Button>
      <Menu
        aria-label="Colour"
        placement="bottom start"
        popoverClassName="min-w-[200px]"
        onAction={select}
      >
        {lastUsed && (
          <MenuSection title="Last used">
            <MenuItem id="last-used" textValue={lastUsed.label} icon={<Swatch option={lastUsed} />}>
              {lastUsed.label}
            </MenuItem>
          </MenuSection>
        )}
        <MenuSection title="Text colour" selectionMode="single" selectedKeys={selected(text)}>
          {text.map((option) => (
            <MenuItem
              key={option.id}
              id={option.id}
              textValue={option.label}
              icon={<Swatch option={option} />}
            >
              {option.label}
            </MenuItem>
          ))}
        </MenuSection>
        <MenuSection
          title="Background colour"
          selectionMode="single"
          selectedKeys={selected(background)}
        >
          {background.map((option) => (
            <MenuItem
              key={option.id}
              id={option.id}
              textValue={option.label}
              icon={<Swatch option={option} />}
            >
              {option.label}
            </MenuItem>
          ))}
        </MenuSection>
      </Menu>
    </MenuTrigger>
  );
}

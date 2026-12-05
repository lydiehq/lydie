import type { ReactNode } from "react";

// A formatting button. The editor package supplies the behaviour (`markActions` etc.); these
// components only draw it, so @lydie/ui stays independent of TipTap.
export type EditorToolbarAction = {
  id: string;
  label: string;
  icon: ReactNode;
  isActive?: boolean;
  isDisabled?: boolean;
  // Keys shown in the tooltip, e.g. ["⌘", "B"].
  hotkeys?: string[];
  onPress: () => void;
};

// A control of its own among the buttons, e.g. the colour menu.
export type EditorToolbarElement = { id: string; element: ReactNode };

export type EditorToolbarItem = EditorToolbarAction | EditorToolbarElement | "separator";

export type BlockTypeOption = { id: string; label: string };

// A colour in the colour menu: a text colour or a highlight ("background"), named as the document
// colour tokens are (`--doc-text-red`, `--doc-highlight-red`); `color: null` is the default.
export type ColorMenuOption = {
  id: string;
  kind: "text" | "background";
  color: string | null;
  label: string;
  isActive?: boolean;
};

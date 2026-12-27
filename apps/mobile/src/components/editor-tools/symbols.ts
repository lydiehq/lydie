import type { SymbolViewProps } from "expo-symbols";

import type { BlockAction } from "@/core/insert-menu";
import type { PhotoSource } from "@/core/photos";

type Symbol = SymbolViewProps["name"];

const PLAIN: Symbol = { ios: "square", android: "crop_square" };

const BLOCKS: Record<string, Symbol> = {
  paragraph: { ios: "textformat", android: "title" },
  heading1: { ios: "1.square", android: "format_h1" },
  heading2: { ios: "2.square", android: "format_h2" },
  heading3: { ios: "3.square", android: "format_h3" },
  bulletList: { ios: "list.bullet", android: "format_list_bulleted" },
  orderedList: { ios: "list.number", android: "format_list_numbered" },
  taskList: { ios: "checklist", android: "checklist" },
  toggle: { ios: "chevron.right", android: "chevron_right" },
  toggleHeading1: { ios: "chevron.right.square", android: "chevron_right" },
  toggleHeading2: { ios: "chevron.right.square", android: "chevron_right" },
  toggleHeading3: { ios: "chevron.right.square", android: "chevron_right" },
  blockquote: { ios: "text.quote", android: "format_quote" },
  callout: { ios: "lightbulb", android: "lightbulb" },
  codeBlock: { ios: "chevron.left.forwardslash.chevron.right", android: "code" },
  mathBlock: { ios: "function", android: "function" },
  table: { ios: "tablecells", android: "table" },
  horizontalRule: { ios: "minus", android: "horizontal_rule" },
};

export const blockSymbol = (id: string): Symbol => BLOCKS[id] ?? PLAIN;

export const PHOTO_ROWS: Record<PhotoSource, { label: string; icon: Symbol }> = {
  library: { label: "Photo", icon: { ios: "photo", android: "image" } },
  camera: { label: "Take photo", icon: { ios: "camera", android: "photo_camera" } },
  scan: {
    label: "Scan document",
    icon: { ios: "doc.viewfinder", android: "document_scanner" },
  },
  clipboard: {
    label: "Paste image",
    icon: { ios: "doc.on.clipboard", android: "content_paste" },
  },
};

export const ACTION_SYMBOLS: Record<BlockAction["id"], Symbol> = {
  duplicate: { ios: "plus.square.on.square", android: "content_copy" },
  moveUp: { ios: "arrow.up", android: "arrow_upward" },
  moveDown: { ios: "arrow.down", android: "arrow_downward" },
  delete: { ios: "trash", android: "delete" },
};

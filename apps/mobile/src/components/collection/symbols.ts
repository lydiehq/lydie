import type { PropertyType, ViewType } from "@lydie/contract";
import type { SymbolViewProps } from "expo-symbols";

type Name = Extract<SymbolViewProps["name"], object>;

export const VIEW_SYMBOLS: Record<ViewType, Name> = {
  table: { ios: "tablecells", android: "table" },
  board: { ios: "rectangle.split.3x1", android: "view_column" },
  list: { ios: "list.bullet", android: "list" },
  calendar: { ios: "calendar", android: "calendar_month" },
  chart: { ios: "chart.bar", android: "bar_chart" },
};

export const TYPE_SYMBOLS: Record<PropertyType, Name> = {
  title: { ios: "textformat", android: "title" },
  text: { ios: "text.alignleft", android: "notes" },
  number: { ios: "number", android: "tag" },
  select: { ios: "chevron.down.circle", android: "arrow_drop_down_circle" },
  multiSelect: { ios: "tag", android: "label" },
  status: { ios: "circle.lefthalf.filled", android: "contrast" },
  date: { ios: "calendar", android: "calendar_today" },
  checkbox: { ios: "checkmark.square", android: "check_box" },
  url: { ios: "link", android: "link" },
  email: { ios: "envelope", android: "mail" },
  phone: { ios: "phone", android: "call" },
  person: { ios: "person", android: "person" },
  files: { ios: "paperclip", android: "attach_file" },
  relation: { ios: "arrow.up.right", android: "arrow_outward" },
  rollup: { ios: "magnifyingglass", android: "search" },
  formula: { ios: "function", android: "function" },
  uniqueId: { ios: "list.number", android: "format_list_numbered" },
  createdTime: { ios: "clock", android: "schedule" },
  updatedTime: { ios: "clock", android: "schedule" },
  createdBy: { ios: "person.crop.circle", android: "account_circle" },
  updatedBy: { ios: "person.crop.circle", android: "account_circle" },
  button: { ios: "bolt", android: "bolt" },
};

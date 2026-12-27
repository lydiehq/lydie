import type { Color } from "@lydie/contract";
import { useColorScheme } from "react-native";

// The same paper and ink as the other Lydie apps.
const light = {
  surface: "#fffefc",
  text: "#0a0a0a",
  secondary: "#6b6b6b",
  tertiary: "#a1a1a1",
  pressed: "rgba(10, 10, 10, 0.05)",
  border: "rgba(10, 10, 10, 0.08)",
  // Around something to press, where it is all that says so.
  outline: "rgba(10, 10, 10, 0.22)",
  danger: "#c81e1e",
  // The buttons a swipe shows, white on all of them.
  swipeFavorite: "#a85a00",
  swipeMove: "#626262",
  swipeTrash: "#d42a2a",
  onAction: "#ffffff",
  // What stands on a sunken ground, as a board's cards on their column.
  raised: "#fffefc",
  sunken: "rgba(10, 10, 10, 0.035)",
};

const dark: typeof light = {
  surface: "#171717",
  text: "#f0f0f0",
  secondary: "#a5a5a5",
  tertiary: "#6e6e6e",
  pressed: "rgba(240, 240, 240, 0.07)",
  border: "rgba(240, 240, 240, 0.08)",
  outline: "rgba(240, 240, 240, 0.26)",
  danger: "#ff7a7a",
  swipeFavorite: "#a85a00",
  swipeMove: "#626262",
  swipeTrash: "#d42a2a",
  onAction: "#ffffff",
  raised: "#212121",
  sunken: "rgba(240, 240, 240, 0.035)",
};

export type OptionColors = Record<Color, { fill: string; text: string }>;

const lightOptions: OptionColors = {
  default: { fill: "#f0f0ee", text: "#333333" },
  gray: { fill: "#e4e4e2", text: "#333333" },
  brown: { fill: "#f3e6d8", text: "#6b3f1d" },
  orange: { fill: "#ffe8d2", text: "#8a3a0c" },
  yellow: { fill: "#fdf1bf", text: "#6f4e07" },
  green: { fill: "#dcf5e3", text: "#14532d" },
  blue: { fill: "#dceafd", text: "#1e3a8a" },
  purple: { fill: "#f0e5fd", text: "#581c87" },
  pink: { fill: "#fce4f0", text: "#831843" },
  red: { fill: "#fde2e1", text: "#7f1d1d" },
};

const darkOptions: OptionColors = {
  default: { fill: "#2a2a2a", text: "#d9d9d9" },
  gray: { fill: "#3a3a3a", text: "#d9d9d9" },
  brown: { fill: "#3d2e22", text: "#e3c4a5" },
  orange: { fill: "#452a17", text: "#fdba74" },
  yellow: { fill: "#403510", text: "#fcd34d" },
  green: { fill: "#17382a", text: "#86efac" },
  blue: { fill: "#1b3050", text: "#93c5fd" },
  purple: { fill: "#36254d", text: "#d8b4fe" },
  pink: { fill: "#43203a", text: "#f9a8d4" },
  red: { fill: "#452020", text: "#fca5a5" },
};

// A chart's bars and lines: a chip's fill is too pale to read against the page.
const marks: Record<Color, string> = {
  default: "#a1a1a1",
  gray: "#737373",
  brown: "#b45309",
  orange: "#f97316",
  yellow: "#eab308",
  green: "#22c55e",
  blue: "#3b82f6",
  purple: "#a855f7",
  pink: "#ec4899",
  red: "#ef4444",
};

export type Theme = {
  dark: boolean;
  colors: typeof light;
  options: OptionColors;
  marks: Record<Color, string>;
};

const themes = {
  light: { dark: false, colors: light, options: lightOptions, marks },
  dark: { dark: true, colors: dark, options: darkOptions, marks },
};

export function useTheme(): Theme {
  return useColorScheme() === "dark" ? themes.dark : themes.light;
}

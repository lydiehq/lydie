import { useColorScheme } from "react-native";

// The same paper and ink as the other Lydie apps.
const light = {
  surface: "#fffefc",
  text: "#0a0a0a",
  secondary: "#6b6b6b",
  tertiary: "#a1a1a1",
  pressed: "rgba(10, 10, 10, 0.05)",
  border: "rgba(10, 10, 10, 0.08)",
};

const dark: typeof light = {
  surface: "#171717",
  text: "#f0f0f0",
  secondary: "#a5a5a5",
  tertiary: "#6e6e6e",
  pressed: "rgba(240, 240, 240, 0.07)",
  border: "rgba(240, 240, 240, 0.08)",
};

export type Theme = { dark: boolean; colors: typeof light };

const themes = { light: { dark: false, colors: light }, dark: { dark: true, colors: dark } };

export function useTheme(): Theme {
  return useColorScheme() === "dark" ? themes.dark : themes.light;
}

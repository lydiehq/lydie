import { DefaultTheme, ThemeProvider } from "expo-router/react-navigation";
import { Stack } from "expo-router/stack";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";

import { OpenFailed } from "@/components/OpenFailed";
import { opening } from "@/core/core";
import type { Core } from "@/core/core";
import { CoreContext } from "@/core/react";
import { useTheme } from "@/theme";

// The splash screen stays until the home screen has its rows (`index.tsx`), so the first thing
// that shows is the notes.
void SplashScreen.preventAutoHideAsync();

export const unstable_settings = { initialRouteName: "index" };

export default function RootLayout() {
  const { dark, colors } = useTheme();
  const [core, setCore] = useState<Core | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  useEffect(() => {
    opening.then(setCore, (error: unknown) => {
      console.error("The workspace could not be opened", error);
      setFailure(error);
      SplashScreen.hide();
    });
  }, []);

  if (failure) return <OpenFailed error={failure} />;
  if (!core) return null;
  const navigation = {
    ...DefaultTheme,
    dark,
    colors: {
      ...DefaultTheme.colors,
      primary: colors.text,
      background: colors.surface,
      card: colors.surface,
      text: colors.text,
      border: colors.border,
    },
  };
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <CoreContext value={core}>
          <ThemeProvider value={navigation}>
            <StatusBar style="auto" />
            <Stack
              screenOptions={{ headerShadowVisible: false, headerBackButtonDisplayMode: "minimal" }}
            >
              <Stack.Screen name="index" />
              <Stack.Screen name="d/[id]" />
            </Stack>
          </ThemeProvider>
        </CoreContext>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

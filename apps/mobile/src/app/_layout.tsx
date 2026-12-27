import { DefaultTheme, ThemeProvider } from "expo-router/react-navigation";
import { Stack } from "expo-router/stack";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useSyncExternalStore } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";

import { OpenFailed } from "@/components/OpenFailed";
import { PageHeaderTitle } from "@/components/PageHeaderTitle";
import { RecordVisits } from "@/components/RecordVisits";
import { UndoBar } from "@/components/UndoBar";
import { coreHost, LOCAL, openWorkspace } from "@/core/core";
import { CoreContext } from "@/core/react";
import { cloud } from "@/core/session-native";
import { useTheme } from "@/theme";

// The splash screen stays until the home screen has its rows (`index.tsx`), so the first thing
// that shows is the notes.
void SplashScreen.preventAutoHideAsync();

// What edits one thing of the page under it.
const SHEET = {
  presentation: "formSheet" as const,
  sheetAllowedDetents: [0.6, 1],
  sheetGrabberVisible: true,
  sheetExpandsWhenScrolledToEdge: true,
};

const pageBar = ({ route }: { route: { params?: object } }) => {
  const id = route.params && "id" in route.params ? String(route.params.id) : "";
  return {
    headerTitle: ({ children }: { children: string }) => (
      <PageHeaderTitle id={id} title={children} />
    ),
  };
};

export const unstable_settings = { initialRouteName: "index" };

export default function RootLayout() {
  const { dark, colors } = useTheme();
  const state = useSyncExternalStore(coreHost.subscribe, coreHost.getSnapshot);
  const failure = state.kind === "failed" ? state.error : null;

  useEffect(() => {
    if (failure === null) return;
    console.error("The workspace could not be opened", failure);
    SplashScreen.hide();
  }, [failure]);

  if (state.kind === "failed") {
    return (
      <OpenFailed
        error={state.error}
        onLocal={state.hosted ? () => void openWorkspace(LOCAL) : undefined}
      />
    );
  }
  if (state.kind === "opening") return null;
  const { core } = state;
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
              {/* The editor saves whole Markdown bodies, so no link opens it on a hosted page. */}
              <Stack.Protected guard={!core.hosted}>
                <Stack.Screen name="d/[id]" options={pageBar} />
              </Stack.Protected>
              <Stack.Protected guard={core.hosted !== null}>
                <Stack.Screen name="cloud/[id]" options={pageBar} />
              </Stack.Protected>
              <Stack.Screen name="trash" />
              <Stack.Screen name="property" options={SHEET} />
              <Stack.Screen name="properties" options={{ ...SHEET, title: "Properties" }} />
              <Stack.Screen name="page-menu" options={SHEET} />
              <Stack.Screen name="collection-views" options={{ ...SHEET, title: "Views" }} />
              <Stack.Screen
                name="collection-filter"
                options={{ ...SHEET, title: "Filter and sort" }}
              />
              <Stack.Screen name="move" options={{ ...SHEET, title: "Move to" }} />
              <Stack.Screen name="move-page" options={{ ...SHEET, title: "Move to" }} />
              <Stack.Protected guard={cloud !== null}>
                <Stack.Screen name="account" options={SHEET} />
                <Stack.Screen name="sign-in" options={{ ...SHEET, sheetAllowedDetents: [1] }} />
              </Stack.Protected>
            </Stack>
            <UndoBar />
            <RecordVisits />
          </ThemeProvider>
        </CoreContext>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

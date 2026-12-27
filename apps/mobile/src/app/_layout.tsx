import { DefaultTheme, ThemeProvider } from "expo-router/react-navigation";
import { Stack } from "expo-router/stack";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useSyncExternalStore } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";

import { CaptureHost } from "@/components/capture/CaptureHost";
import { NotificationTaps } from "@/components/inbox/NotificationTaps";
import { OpenFailed } from "@/components/OpenFailed";
import { RecordVisits } from "@/components/RecordVisits";
import { Toasts } from "@/components/Toasts";
import { coreHost, LOCAL, openWorkspace } from "@/core/core";
import { CoreContext } from "@/core/react";
import { cloud } from "@/core/session-native";
import { toasts } from "@/core/toast";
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

// At the start for what is in the window by then, at the end for certain.
const RAISES_TOAST = {
  transitionStart: ({ data }: { data: { closing: boolean } }) => {
    if (!data.closing) toasts.raise();
  },
  transitionEnd: ({ data }: { data: { closing: boolean } }) => {
    if (!data.closing) toasts.raise();
  },
};

// The screen says the rest (`PageBar`); without a title the route's name would show first.
const PAGE = { title: "" };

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
  // Its own ground: through the system's glass a table's colours smear behind the words.
  const sheet = { ...SHEET, contentStyle: { backgroundColor: colors.surface } };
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
              screenListeners={RAISES_TOAST}
              screenOptions={{ headerShadowVisible: false, headerBackButtonDisplayMode: "minimal" }}
            >
              <Stack.Screen name="index" />
              {/* The editor saves whole Markdown bodies, so no link opens it on a hosted page. */}
              <Stack.Protected guard={!core.hosted}>
                <Stack.Screen name="d/[id]" options={PAGE} />
              </Stack.Protected>
              <Stack.Protected guard={core.hosted !== null}>
                <Stack.Screen name="cloud/[id]" options={PAGE} />
              </Stack.Protected>
              <Stack.Screen name="trash" />
              <Stack.Screen name="inbox" options={{ title: "Inbox" }} />
              <Stack.Screen name="threads" options={{ ...sheet, title: "Comments" }} />
              <Stack.Screen name="capture" options={sheet} />
              <Stack.Screen name="capture-new" options={{ title: "", animation: "none" }} />
              <Stack.Screen name="property" options={sheet} />
              <Stack.Screen name="properties" options={{ ...sheet, title: "Properties" }} />
              <Stack.Screen name="page-menu" options={sheet} />
              <Stack.Screen name="collection-views" options={{ ...sheet, title: "Views" }} />
              <Stack.Screen
                name="collection-filter"
                options={{ ...sheet, title: "Filter and sort" }}
              />
              <Stack.Screen name="move" options={{ ...sheet, title: "Move to" }} />
              <Stack.Screen name="move-page" options={{ ...sheet, title: "Move to" }} />
              <Stack.Protected guard={cloud !== null}>
                <Stack.Screen name="account" options={sheet} />
                <Stack.Screen
                  name="delete-account"
                  options={{ ...sheet, title: "Delete account", sheetAllowedDetents: [1] }}
                />
                <Stack.Screen name="sign-in" options={{ ...sheet, sheetAllowedDetents: [1] }} />
              </Stack.Protected>
            </Stack>
            <Toasts />
            <RecordVisits />
            <NotificationTaps />
            <CaptureHost />
          </ThemeProvider>
        </CoreContext>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

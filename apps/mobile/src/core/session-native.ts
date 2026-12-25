import { createScopePreference } from "@lydie/sync";
import type { SecretStorage, Session, SessionUser } from "@lydie/sync";
// The account on this phone: the keychain, the network and the system's browser session.
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";

import { cloudUrl, createMobileSession, createSecrets, signInWithGoogle } from "./session";

export type Cloud = {
  session: Session;
  // Also what is not secret: which workspace opens, which accounts signed out.
  kv: SecretStorage;
  scopes: ReturnType<typeof createScopePreference>;
};

// The first launch after a restart can come before the phone is unlocked, and the token stays on
// this device: not in a backup restored to another.
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

function createCloud(): Cloud | null {
  // Written out in full: Metro replaces it with the setting when it bundles.
  const baseUrl = cloudUrl(process.env.EXPO_PUBLIC_LYDIE_API_URL);
  if (!baseUrl) return null;
  const kv = createSecrets({
    getItemAsync: (key) => SecureStore.getItemAsync(key, OPTIONS),
    setItemAsync: (key, value) => SecureStore.setItemAsync(key, value, OPTIONS),
    deleteItemAsync: (key) => SecureStore.deleteItemAsync(key, OPTIONS),
  });
  const session = createMobileSession({
    baseUrl,
    secrets: kv,
    fetch: (input, init) => fetch(input, init),
    version: Constants.expoConfig?.version ?? "0.0.0",
    system: Platform.OS === "ios" ? (Platform.isPad ? "iPad" : "iPhone") : "Android",
  });
  return { session, kv, scopes: createScopePreference(kv) };
}

// Null when the build has no EXPO_PUBLIC_LYDIE_API_URL: the app is then its local workspace only.
export const cloud: Cloud | null = createCloud();

export function googleSignIn(session: Session): Promise<SessionUser | null> {
  return signInWithGoogle(session, (url, returnTo) =>
    WebBrowser.openAuthSessionAsync(url, returnTo),
  );
}

import { createScopePreference } from "@lydie/sync";
import type { SecretStorage, Session, SessionUser } from "@lydie/sync";
// The account on this phone: the keychain, the network, the system's browser session and Apple's sheet.
import * as AppleAuthentication from "expo-apple-authentication";
import Constants from "expo-constants";
import { File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";

import {
  cloudUrl,
  createMobileSession,
  createSecrets,
  forgetEarlierInstall,
  signInWithApple,
  signInWithGoogle,
} from "./session";

export type Cloud = {
  session: Session;
  // Also what is not secret: which workspace opens, which accounts signed out.
  kv: SecretStorage;
  scopes: ReturnType<typeof createScopePreference>;
  // Before the session is read: see `forgetEarlierInstall`.
  settleInstall(): Promise<void>;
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
  const marker = new File(Paths.document, ".installed");
  return {
    session,
    kv,
    scopes: createScopePreference(kv),
    settleInstall: () =>
      forgetEarlierInstall({
        baseUrl,
        secrets: kv,
        marker: { exists: () => marker.exists, create: () => marker.create() },
      }),
  };
}

// Null when the build has no EXPO_PUBLIC_LYDIE_API_URL: the app is then its local workspace only.
export const cloud: Cloud | null = createCloud();

type Again = { sameUserAs?: string };

export function googleSignIn({ session, kv }: Cloud, again?: Again): Promise<SessionUser | null> {
  return signInWithGoogle(
    session,
    kv,
    (url, returnTo) => WebBrowser.openAuthSessionAsync(url, returnTo),
    again,
  );
}

export const hasAppleSignIn = Platform.OS === "ios";

export function appleSignIn({ session }: Cloud, again?: Again) {
  const { FULL_NAME, EMAIL } = AppleAuthentication.AppleAuthenticationScope;
  return signInWithApple(
    session,
    (nonce) =>
      AppleAuthentication.signInAsync({ nonce, requestedScopes: again ? [] : [FULL_NAME, EMAIL] }),
    again,
  );
}

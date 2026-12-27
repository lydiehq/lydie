import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import { randomUUID } from "expo-crypto";
import { Platform } from "react-native";

import { createPush, pushTarget } from "./inbox-push";
import type { NativePush, Push, PushTarget } from "./inbox-push";
import { cloud } from "./session-native";

type Notifications = typeof import("expo-notifications");

// Loading the package in a build without its native part ends the app.
const notifications: Notifications | null =
  Platform.OS === "ios" && requireOptionalNativeModule("ExpoPushTokenManager")
    ? (require("expo-notifications") as Notifications)
    : null;

function createNative({
  getPermissionsAsync,
  requestPermissionsAsync,
  getDevicePushTokenAsync,
}: Notifications): NativePush {
  return {
    async permission() {
      const { granted, canAskAgain } = await getPermissionsAsync();
      return granted ? "granted" : canAskAgain ? "undetermined" : "denied";
    },
    request: async () => (await requestPermissionsAsync()).granted,
    async address() {
      const { data } = await getDevicePushTokenAsync();
      return {
        platform: "ios",
        token: String(data),
        app: Constants.expoConfig?.ios?.bundleIdentifier ?? "co.lydie.app",
        environment: __DEV__ ? "sandbox" : "production",
      };
    },
  };
}

// Null when the build has no accounts.
export const push: Push | null = cloud
  ? createPush({
      session: cloud.session,
      kv: cloud.kv,
      native: notifications && createNative(notifications),
      newId: randomUUID,
    })
  : null;

// Also while the app is open: the inbox is not always in sight.
notifications?.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

// Calls `onTarget` for a notification that was tapped, also the one that started the app.
export function onNotificationTap(onTarget: (target: PushTarget) => void): () => void {
  if (!notifications) return () => {};
  const { getLastNotificationResponse, clearLastNotificationResponse } = notifications;
  const take = () => {
    const response = getLastNotificationResponse();
    if (!response) return;
    // Or the next start would open it again.
    clearLastNotificationResponse();
    const target = pushTarget(response.notification.request.content.data);
    if (target) onTarget(target);
  };
  const subscription = notifications.addNotificationResponseReceivedListener(take);
  take();
  return () => subscription.remove();
}

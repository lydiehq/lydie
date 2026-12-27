// Where this app is updated. `setting` is EXPO_PUBLIC_LYDIE_UPDATE_URL, the app's TestFlight or App
// Store page; without it, the TestFlight app or the Play Store.
export function updateLink(setting: string | undefined, system: string): string {
  try {
    const url = new URL(setting?.trim() ?? "");
    if (url.protocol === "https:") return url.toString();
  } catch {
    // Not set.
  }
  return system === "android" ? "market://details?id=co.lydie.app" : "itms-beta://";
}

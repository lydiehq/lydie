import * as host from "@lydie/host";

export {
  OUTDATED_HOLD_MS,
  ProviderSignInError,
  SIGN_IN_RETURN,
  asMobileApp,
  createMobileSession,
  createSecrets,
  forgetEarlierInstall,
  holdWhileOutdated,
  isLocalAddress,
  isSignInLink,
  signInFailure,
  signInWithApple,
  signInWithGoogle,
} from "@lydie/host";
export type { AppleCredential, NativeSecrets, OpenAuthSession, SignInFailure } from "@lydie/host";

export const cloudUrl = (
  setting: string | undefined,
  allowLocal: boolean = isDevelopment(),
): string | null => host.cloudUrl(setting, allowLocal);

function isDevelopment(): boolean {
  const { __DEV__: dev } = globalThis as { __DEV__?: boolean };
  return dev === true || process.env.EXPO_PUBLIC_CLOUD_PROBE === "1";
}

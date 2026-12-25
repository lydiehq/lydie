import { isSignInLink } from "../core/session";

// A sign-in's return that arrives as a link was sent by someone else, or by an attempt that is
// over: null leaves the app where it is, and at launch opens Home.
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  if (!isSignInLink(path)) return path;
  return initial ? "/" : null;
}

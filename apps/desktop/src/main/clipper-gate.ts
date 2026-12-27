// Who gets the web clipper's folders, and turning them on and off as that changes (Electron-free,
// unit-tested; clipper.ts does the work).
import type { Observable, SessionState } from "@lydie/sync";

// "always" is for tests, which have no account to sign in with.
export type ClipperAccess = "off" | "admins" | "always";

export function clipperAccess(options: {
  packaged: boolean;
  flatpak: boolean;
  // Test runs that name the NativeMessagingHosts folders to write to.
  testHosts: boolean;
  env: Record<string, string | undefined>;
}): ClipperAccess {
  // The sandbox hides the browsers' profiles, and a browser could not start `/app/…`.
  if (options.flatpak) return "off";
  // Packaged test runs use a profile they delete, which the real browsers would be left pointing at.
  if (options.packaged) return options.env.LYDIE_USER_DATA ? "off" : "admins";
  if (!options.testHosts) return "off";
  return options.env.LYDIE_CLIPPER === "1" ? "always" : "admins";
}

// The flag as the server sent it with the session. An expired session counts as signed out.
const isLydieAdmin = (state: SessionState) =>
  state.status === "signed-in" && state.user.admin === true;

export type ClipperGateOptions = {
  access: Exclude<ClipperAccess, "off">;
  session: Observable<SessionState>;
  // The stored session is loaded: before that, `session` says signed out.
  ready: Promise<unknown>;
  on: () => Promise<void>;
  // Also run at a start without an admin: the last run may have been one's.
  off: () => Promise<void>;
  onError: (error: unknown) => void;
};

export type ClipperGate = {
  // Stops following the account and leaves things as they are. Resolves once nothing is running.
  close(): Promise<void>;
};

export function followAdmin(options: ClipperGateOptions): ClipperGate {
  const wanted = () => options.access === "always" || isLydieAdmin(options.session.get());
  let applied: boolean | null = null;
  let closed = false;
  let running: Promise<void> | null = null;

  const run = async () => {
    await (options.access === "admins" ? options.ready : null);
    while (!closed && applied !== wanted()) {
      const next = wanted();
      try {
        await (next ? options.on() : options.off());
      } catch (error) {
        options.onError(error);
      }
      applied = next;
    }
    running = null;
  };
  const settle = () => {
    if (!closed) running ??= run();
  };

  const unsubscribe = options.session.subscribe(settle);
  settle();
  return {
    close: async () => {
      closed = true;
      unsubscribe();
      await running;
    },
  };
}

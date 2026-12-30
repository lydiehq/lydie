import type { SyncStatus as PowerSyncStatus } from "@powersync/common";

// Of a token's last minute nothing is asked with it.
const MARGIN_MS = 60_000;
// Tries that fail one after another before it is more than a passing fault.
const TRIES = 2;
// A device whose clock is wrong finds every token expired: it must not ask for them without end.
const RENEW_EVERY_MS = 60_000;
// PowerSync tries again five seconds after a stream that ended. Without a try by then it was told to stop.
const QUIET_MS = 15_000;

// The connection that was replaced tells its end, with its error, before the new one begins. By then at the
// latest it has.
const REPLACED_MS = 5_000;

// What the person need know of the download. `retrying`: it is being taken up again, and most often that is
// all there was. `refused`: also a token made for it just now.
export type DownloadState = "well" | "retrying" | "failed" | "refused";

export type DownloadWatch = {
  readonly state: DownloadState;
  // PowerSync said how it is.
  see(status: PowerSyncStatus): void;
  // Someone is waiting for it (the app came to the foreground): no stream outlives its token.
  look(): void;
  // PowerSync was told to connect, or to stop.
  reset(): void;
};

// The status is all that comes out of PowerSync, on the web out of a shared worker, where an error may
// have kept no more than its message.
export function isTokenRefused(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    (error as { status?: unknown }).status === 401 ||
    /PSYNC_S21\d\d|^Received 401\b/.test(error.message)
  );
}

// PowerSync opens a stream with the token it has, expired or not, drops one that is refused, and tries again
// five seconds later. Until a whole sync has come through it reports the error. This renews such a token
// at once, by connecting anew, and tells a passing fault from one that stays.
export function createDownloadWatch(options: {
  // When the last token this device was given ends; null when another tab asked for it.
  tokenEndsAt(): number | null;
  // Connects PowerSync anew, which asks for a token.
  renew(): void;
  onChange(): void;
}): DownloadWatch {
  let state: DownloadState = "well";
  let isTrying = false;
  let failures = 0;
  let renewedAt: number | null = null;
  // Renewed, and the stream has not opened since.
  let isRenewed = false;
  // And the new connection has not begun either.
  let isReplacing = false;
  let seen: unknown;
  let quiet: ReturnType<typeof setTimeout> | undefined;

  const stopQuiet = () => {
    clearTimeout(quiet);
    quiet = undefined;
  };
  function become(next: DownloadState) {
    if (next !== "retrying") stopQuiet();
    if (state === next) return;
    state = next;
    options.onChange();
  }
  const endsWithin = (ms: number) => {
    const endsAt = options.tokenEndsAt();
    return endsAt !== null && endsAt - ms <= Date.now();
  };
  function renew(): boolean {
    const now = Date.now();
    if (renewedAt !== null && Math.abs(now - renewedAt) < RENEW_EVERY_MS) return false;
    renewedAt = now;
    isRenewed = isReplacing = true;
    isTrying = false;
    become("retrying");
    options.renew();
    return true;
  }

  return {
    get state() {
      return state;
    },
    see({ connected, connecting, dataFlowStatus: { downloadError, uploadError } }) {
      // Asking for a write checkpoint takes the same token.
      const refusedUpload = isTokenRefused(uploadError) ? uploadError : undefined;
      const error = downloadError ?? refusedUpload;
      if (isReplacing) {
        const isReplaced = Math.abs(Date.now() - (renewedAt ?? 0)) < REPLACED_MS;
        if (isReplaced && (error || !(connected || connecting))) return;
        isReplacing = false;
      }
      const isNewRefusal = refusedUpload !== undefined && refusedUpload !== seen;
      seen = refusedUpload;
      if (connected && !error) {
        isTrying = true;
        isRenewed = false;
        failures = 0;
        return become("well");
      }
      // It tries: whatever comes of that is told below.
      if (error || connecting) stopQuiet();
      // PowerSync tells the error first and that the stream is gone after it.
      const isOver = isTrying && !connected && !connecting;
      const isRefused = isTokenRefused(error);
      // A renewed token can expire too, before it was of any use.
      const isFresh = isRenewed && !endsWithin(0);
      if (connected || connecting) isTrying = true;
      if (!isOver && !isNewRefusal) {
        // What failed before was something else: this one is about to be renewed.
        const isNew = state === "well" || (state === "failed" && isRefused && !isFresh);
        if (error && isNew) become("retrying");
        return;
      }
      if (isOver) isTrying = false;
      if (isRefused && isFresh) return become("refused");
      if ((isRefused || endsWithin(MARGIN_MS)) && !isFresh && renew()) return;
      if (error && ++failures >= TRIES) return become("failed");
      if (state !== "well") return;
      become("retrying");
      if (!error) quiet = setTimeout(() => become("well"), QUIET_MS);
    },
    look() {
      if (endsWithin(0)) renew();
    },
    reset() {
      isTrying = isRenewed = isReplacing = false;
      failures = 0;
      renewedAt = null;
      become("well");
    },
  };
}

// The last things that went wrong with sync, for a person to copy to someone who helps: nobody can read a phone's
// console from elsewhere. When, what kind and the server's code; never a server's words, which can name a page.
import { createObservable } from "@lydie/sync";
import type { Observable, RejectedChange, SyncStatus } from "@lydie/sync";

const KEPT = 20;

export type SyncLog = {
  // The newest first.
  lines: Observable<readonly string[]>;
  follow(hosted: Followed): () => void;
};
type Followed = {
  status: Observable<SyncStatus>;
  rejected: Observable<readonly Pick<RejectedChange, "operationId" | "operation" | "reason">[]>;
};

// PowerSync's codes and HTTP's, out of an error's text.
const codesIn = (text: string | null) =>
  [...new Set(text?.match(/\bPSYNC_S\d+\b|\b[45]\d\d\b/g) ?? [])].join(" ");

const two = (n: number) => String(n).padStart(2, "0");
const written = (at: Date) =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;

export function createSyncLog(options: {
  read(): Promise<string | null>;
  write(json: string): Promise<void>;
  now?: () => Date;
}): SyncLog {
  const now = options.now ?? (() => new Date());
  const lines = createObservable<readonly string[]>([]);
  let writing: Promise<unknown> = options
    .read()
    .then((json) => {
      const before = json === null ? [] : (JSON.parse(json) as unknown);
      if (Array.isArray(before)) lines.set([...lines.get(), ...before.map(String)].slice(0, KEPT));
    })
    .catch(() => {});

  function note(...words: string[]) {
    lines.set(
      [[written(now()), ...words.filter(Boolean)].join("  "), ...lines.get()].slice(0, KEPT),
    );
    writing = writing.then(() => options.write(JSON.stringify(lines.get()))).catch(() => {});
  }

  return {
    lines,
    follow({ status, rejected }) {
      let last = "";
      const refused = new Set(rejected.get().map(({ operationId }) => operationId));
      const look = () => {
        const { state, reason, error, pendingOperations } = status.get();
        const isWrong =
          state === "error" || state === "auth-expired" || (state === "offline" && error);
        const said = isWrong ? [reason ?? state, codesIn(error)] : [];
        const key = said.join(" ");
        if (key === last) return;
        last = key;
        if (isWrong) note(...said, pendingOperations > 0 ? `${pendingOperations} waiting` : "");
      };
      const offs = [
        status.subscribe(look),
        rejected.subscribe(() => {
          for (const { operationId, operation, reason } of rejected.get()) {
            if (refused.has(operationId)) continue;
            refused.add(operationId);
            note("refused", operation, reason.code);
          }
        }),
      ];
      look();
      return () => {
        for (const off of offs) off();
      };
    },
  };
}

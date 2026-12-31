// The import that writes pages now, apart from the dialog that started it: closing that leaves it
// running. One at a time in a window.
import { plural } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";
import { runImport } from "@lydie/plugin-api/import";
import type { ImportPlan, ImportResult, ImportRunProgress } from "@lydie/plugin-api/import";

export type ImportRun =
  | { kind: "none" }
  | { kind: "running"; from: string; plan: ImportPlan; progress: ImportRunProgress | null }
  | { kind: "done"; from: string; result: ImportResult }
  | { kind: "failed"; from: string; plan: ImportPlan; message: string };

type RunApp = Pick<AppApi, "backend" | "workspace" | "notify" | "openDoc">;
type Running = Extract<ImportRun, { kind: "running" }>;

const NONE: ImportRun = { kind: "none" };

export function createImportRuns() {
  let run: ImportRun = NONE;
  let abort: AbortController | null = null;
  const listeners = new Set<() => void>();
  const set = (next: ImportRun) => {
    run = next;
    for (const listener of listeners) listener();
  };

  // With no dialog to show the end, a notice does; the dialog still has it when opened again.
  const tell = (app: RunApp, ended: Extract<ImportRun, { kind: "done" | "failed" }>) => {
    if (listeners.size > 0) return;
    if (ended.kind === "failed") {
      app.notify({
        title: `The import from ${ended.from} stopped`,
        description: ended.message,
        kind: "error",
        duration: Infinity,
      });
      return;
    }
    const { result } = ended;
    const left = result.warnings.length;
    app.notify({
      title: `Imported ${plural(result.pages, "page")} from ${ended.from}`,
      ...(left > 0
        ? {
            description: `${plural(left, "thing")} did not carry over. See Settings → Import and export.`,
          }
        : {}),
      kind: left > 0 ? "warning" : "success",
      duration: Infinity,
      action: { label: "Open", onPress: () => app.openDoc(result.rootId) },
    });
  };

  return {
    get: () => run,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async start(app: RunApp, from: string, plan: ImportPlan) {
      if (run.kind === "running") return;
      const controller = new AbortController();
      abort = controller;
      let current: Running = { kind: "running", from, plan, progress: null };
      set(current);
      const ended = await runImport(app, plan, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (run !== current) return;
          current = { ...current, progress };
          set(current);
        },
      }).then(
        (result) => ({ kind: "done" as const, from, result }),
        (error: unknown) => ({
          kind: "failed" as const,
          from,
          plan,
          message: `${error instanceof Error ? error.message : String(error)}. What was imported so far is in the sidebar.`,
        }),
      );
      tell(app, ended);
      set(ended);
    },
    stop: () => abort?.abort(),
    // The end has been seen.
    clear() {
      if (run.kind === "done" || run.kind === "failed") set(NONE);
    },
  };
}

export const importRuns = createImportRuns();

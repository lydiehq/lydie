// Importing from a source (an `importer` contribution): how to get the files out of it, picking
// them, reading them into a plan (with a summary of what comes in), writing it with `runImport`,
// and what did not carry over. Rendered by the settings page, not opened as an overlay, which
// would close Settings.
import { plural, useApp } from "@lydie/plugin-api";
import type { ImporterDef } from "@lydie/plugin-api";
import { skipUnattachable } from "@lydie/plugin-api/import";
import type { ImportPlan, ImportProgress, ImportWarning } from "@lydie/plugin-api/import";
import { Button, Dialog, DropZone, Heading, Modal, ProgressBar } from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { importRuns } from "./import-run.ts";
import type { ImportRun } from "./import-run.ts";
import { describePlan, phaseLabel } from "./import-summary.ts";

type Step =
  | { kind: "pick" }
  | { kind: "reading"; progress: ImportProgress | null }
  | { kind: "review"; plan: ImportPlan };

function pickFiles(accept: readonly string[]): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept.join(",");
    input.multiple = true;
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

function Warnings({ warnings }: { warnings: readonly ImportWarning[] }) {
  const [all, setAll] = useState(false);
  if (!warnings.length) return null;
  const shown = all ? warnings : warnings.slice(0, 6);
  return (
    <div className="flex flex-col gap-1 rounded-md bg-gray-950/3 p-3 text-xs text-gray-700">
      <p className="font-medium text-gray-900">
        {plural(warnings.length, "thing")} did not carry over as in the source
      </p>
      <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto" data-testid="import-warnings">
        {shown.map((w, i) => (
          <li key={i}>
            {w.source && <span className="font-medium">{w.source}: </span>}
            {w.message}
          </li>
        ))}
      </ul>
      {warnings.length > shown.length && (
        <Button size="xs" variant="ghost" className="self-start" onPress={() => setAll(true)}>
          Show all {warnings.length}
        </Button>
      )}
    </div>
  );
}

export function ImportDialog({ importer, close }: { importer: ImporterDef; close: () => void }) {
  const app = useApp();
  const [picked, setStep] = useState<Step>({ kind: "pick" });
  // One that was left running, or ended while this was closed, comes first, from any source.
  const run = useSyncExternalStore(importRuns.subscribe, importRuns.get);
  const step: Step | Extract<ImportRun, { kind: "running" | "done" }> =
    run.kind === "none" ? picked : run.kind === "failed" ? { kind: "review", plan: run.plan } : run;
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  // Reading ends with the dialog; an import that writes goes on (`importRuns`).
  useEffect(() => () => abort.current?.abort(), []);
  const busy = step.kind === "reading";
  const from = run.kind === "none" ? importer.name : run.from;
  const shownError = run.kind === "failed" ? `The import stopped: ${run.message}` : error;
  const synced = app.workspace.mode === "synced";

  const read = async (files: readonly File[]) => {
    if (!files.length) return;
    setError(null);
    const controller = new AbortController();
    abort.current = controller;
    setStep({ kind: "reading", progress: null });
    // The throw outside the try statement, where the React Compiler cannot compile one.
    const readPlan = async () => {
      const plan = await importer.read(files, {
        app,
        signal: controller.signal,
        // Only while still reading: a late report does not bring the step back.
        onProgress: (progress) =>
          setStep((current) =>
            current.kind === "reading" && abort.current === controller && !controller.signal.aborted
              ? { kind: "reading", progress }
              : current,
          ),
      });
      if (!plan.pages.length) throw new Error("There is nothing to import in these files.");
      // Shortcuts, programs, OS junk and (in a cloud workspace) types the core refuses are left
      // out now, named once among the warnings, rather than each failing after the import.
      return skipUnattachable(plan, { hosted: synced });
    };
    try {
      setStep({ kind: "review", plan: await readPlan() });
    } catch (e) {
      setStep({ kind: "pick" });
      if (!isAbort(e)) setError(e instanceof Error ? e.message : String(e));
    }
  };

  const start = (plan: ImportPlan) => {
    setError(null);
    setStep({ kind: "review", plan });
    void importRuns.start(app, from, plan);
  };
  const leave = () => {
    importRuns.clear();
    close();
  };

  const open = (id: string) => {
    leave();
    app.overlays.close("settings");
    app.openDoc(id);
  };

  return (
    <Modal
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(isOpen) => !isOpen && !busy && leave()}
      size="md"
    >
      <Dialog aria-label={`Import from ${from}`} className="flex flex-col gap-3 p-5">
        <Heading slot="title" className="text-base font-medium text-gray-900">
          Import from {from}
        </Heading>

        {step.kind === "pick" && (
          <>
            {importer.instructions && (
              <div className="text-sm text-gray-600">{importer.instructions}</div>
            )}
            <DropZone
              data-testid="import-drop"
              aria-label="Drop the file here"
              onDrop={(event) =>
                void Promise.all(
                  event.items.flatMap((item) => (item.kind === "file" ? [item.getFile()] : [])),
                ).then(read)
              }
              className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-gray-950/15 px-4 py-6 text-center text-sm text-gray-600 drop-target:border-gray-950/30 drop-target:bg-gray-950/4"
            >
              <span>Drop the file here, or</span>
              <Button
                size="sm"
                variant="secondary"
                onPress={() => void pickFiles(importer.accept).then(read)}
              >
                Choose file…
              </Button>
            </DropZone>
          </>
        )}

        {step.kind === "reading" && (
          <ProgressBar
            label={step.progress?.label ?? "Reading the files"}
            value={step.progress?.done ?? 0}
            maxValue={Math.max(1, step.progress?.total ?? 1)}
            isIndeterminate={!step.progress?.total}
          />
        )}

        {step.kind === "review" && (
          <div className="flex flex-col gap-2 text-sm text-gray-700" data-testid="import-summary">
            <p>{describePlan(step.plan)}</p>
            <p className="text-xs text-gray-500">
              Everything goes under a new page, “{step.plan.rootTitle}”, at the top of the sidebar.
              {synced && " It uploads to the cloud in the background."}
            </p>
            <Warnings warnings={step.plan.warnings} />
          </div>
        )}

        {step.kind === "running" && (
          <div className="flex flex-col gap-2" data-testid="import-progress">
            <ProgressBar
              label={step.progress ? phaseLabel(step.progress.phase) : "Starting"}
              value={step.progress?.done ?? 0}
              maxValue={Math.max(1, step.progress?.total ?? 1)}
            />
            <p className="text-xs text-gray-500">
              You can close this and keep working. Keep Lydie open until it is done.
            </p>
          </div>
        )}

        {step.kind === "done" && (
          <div className="flex flex-col gap-2 text-sm text-gray-700" data-testid="import-done">
            <p>
              {step.result.stopped ? "Stopped. Imported" : "Imported"}{" "}
              {plural(step.result.pages, "page")}
              {step.result.databases > 0 && `, ${plural(step.result.databases, "collection")}`}
              {step.result.files > 0 && ` and ${plural(step.result.files, "file")}`} into “
              {step.result.rootTitle}”.
              {synced && " They upload to the cloud in the background."}
            </p>
            {step.result.failedFiles.length > 0 && (
              <p className="text-xs text-amber-800">
                {plural(step.result.failedFiles.length, "file")} could not be added.
              </p>
            )}
            <Warnings warnings={step.result.warnings} />
          </div>
        )}

        {shownError && (
          <p role="alert" className="text-sm text-red-600">
            {shownError}
          </p>
        )}

        <div className="mt-2 flex justify-end gap-2">
          {busy ? (
            <Button variant="secondary" size="sm" onPress={() => abort.current?.abort()}>
              Stop
            </Button>
          ) : step.kind === "running" ? (
            <>
              <Button variant="secondary" size="sm" onPress={importRuns.stop}>
                Stop
              </Button>
              <Button size="sm" onPress={leave}>
                Continue in the background
              </Button>
            </>
          ) : step.kind === "done" ? (
            <>
              <Button variant="secondary" size="sm" onPress={leave}>
                Close
              </Button>
              <Button size="sm" onPress={() => open(step.result.rootId)}>
                Open “{step.result.rootTitle}”
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" size="sm" onPress={leave}>
                Cancel
              </Button>
              {step.kind === "review" && (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    onPress={() => {
                      importRuns.clear();
                      setStep({ kind: "pick" });
                    }}
                  >
                    Choose another file
                  </Button>
                  <Button size="sm" onPress={() => start(step.plan)}>
                    Import
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </Dialog>
    </Modal>
  );
}

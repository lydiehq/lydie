import { useApp, useAsyncAction } from "@lydie/plugin-api";
import {
  Button,
  Checkbox,
  Dialog,
  Heading,
  Modal,
  Radio,
  RadioGroup,
  Select,
  SelectItem,
} from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

import { pageFragment, readPage, renderBody } from "./document.ts";
import type { ExportPage, Paper } from "./document.ts";
import { exportPage, printPage } from "./run.ts";
import { loadProperties, loadSettings, saveProperties, saveSettings } from "./settings.ts";
import type { Format, Settings } from "./settings.ts";
import { EXPORT_CSS } from "./stylesheet.ts";

export type ExportProps = { documentId: string };

type Loaded =
  { kind: "loading" } | { kind: "missing" } | { kind: "ready"; page: ExportPage; body: string };

const FORMATS: { id: Format; label: string }[] = [
  { id: "pdf", label: "PDF" },
  { id: "html", label: "HTML" },
  { id: "markdown", label: "Markdown" },
];

const SHEET_WIDTH: Record<Paper, string> = { a4: "210mm", letter: "8.5in" };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function ExportDialog({ close, props }: { close: () => void; props: unknown }) {
  const app = useApp();
  const { documentId } = props as ExportProps;
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [settings, setSettings] = useState<Settings>(() =>
    loadSettings(app.storage, navigator.language),
  );
  const [shown, setShown] = useState<readonly string[]>([]);

  useEffect(() => {
    let live = true;
    void (async () => {
      const page = await readPage(app, documentId);
      if (!live) return;
      if (!page) return setLoaded({ kind: "missing" });
      const body = await renderBody(app, page);
      if (!live) return;
      setShown(loadProperties(app.storage, page.collectionId));
      setLoaded({ kind: "ready", page, body });
    })().catch(() => {
      if (live) setLoaded({ kind: "missing" });
    });
    return () => {
      live = false;
    };
  }, [app, documentId]);

  const change = (patch: Partial<Settings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveSettings(app.storage, next);
  };
  const toggle = (page: ExportPage, id: string, on: boolean) => {
    const next = on ? [...shown, id] : shown.filter((other) => other !== id);
    setShown(next);
    saveProperties(app.storage, page.collectionId, next);
  };

  const layout = { title: settings.title, properties: shown };
  const save = useAsyncAction(async () => {
    if (loaded.kind !== "ready") return;
    const outcome = await exportPage(app, loaded.page, settings, layout);
    if (outcome === "cancelled") return;
    if (outcome === "saved") {
      app.notify({ title: `Exported “${loaded.page.title}”`, kind: "success" });
    }
    close();
  });
  const print = useAsyncAction(async () => {
    if (loaded.kind !== "ready") return;
    await printPage(app, loaded.page, settings, layout);
  });
  const error = save.error ?? print.error;
  const busy = save.pending || print.pending;
  const paged = settings.format !== "markdown";
  const browserPdf = settings.format === "pdf" && !app.pdf;

  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="4xl">
      <Dialog aria-label="Export page" className="flex max-h-[85vh] min-h-0 flex-col p-5">
        <Heading slot="title" className="mb-4 text-base font-medium text-gray-900">
          Export page
        </Heading>
        <div className="flex min-h-0 grow gap-5">
          <div className="flex w-60 shrink-0 flex-col gap-4 overflow-y-auto pr-1">
            <RadioGroup
              label="Format"
              value={settings.format}
              onChange={(format) => change({ format: format as Format })}
            >
              {FORMATS.map((f) => (
                <Radio key={f.id} value={f.id}>
                  {f.label}
                </Radio>
              ))}
            </RadioGroup>
            {paged && (
              <Select
                label="Paper"
                selectedKey={settings.paper}
                onSelectionChange={(paper) => change({ paper: paper as Paper })}
              >
                <SelectItem id="a4">A4</SelectItem>
                <SelectItem id="letter">Letter</SelectItem>
              </Select>
            )}
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-gray-600">Include</span>
              <Checkbox isSelected={settings.title} onChange={(title) => change({ title })}>
                Title
              </Checkbox>
              {settings.format === "pdf" && app.pdf && (
                <Checkbox
                  isSelected={settings.pageNumbers}
                  onChange={(pageNumbers) => change({ pageNumbers })}
                >
                  Page numbers
                </Checkbox>
              )}
            </div>
            {loaded.kind === "ready" && loaded.page.properties.length > 0 && (
              <div className="flex flex-col gap-2" data-testid="export-properties">
                <span className="text-xs font-medium text-gray-600">Properties</span>
                {loaded.page.properties.map((p) => (
                  <Checkbox
                    key={p.id}
                    isSelected={shown.includes(p.id)}
                    onChange={(on) => toggle(loaded.page, p.id, on)}
                  >
                    {p.name}
                  </Checkbox>
                ))}
              </div>
            )}
          </div>
          <div
            className="min-h-0 grow overflow-auto rounded-lg border border-gray-950/8 bg-gray-950/4 p-4"
            data-testid="export-preview"
          >
            {loaded.kind === "loading" && <div className="h-80" aria-busy="true" />}
            {loaded.kind === "missing" && (
              <p className="text-sm text-gray-500">This page cannot be read.</p>
            )}
            {loaded.kind === "ready" &&
              (settings.format === "markdown" ? (
                <pre className="text-xs whitespace-pre-wrap text-gray-700">
                  {loaded.page.markdown}
                </pre>
              ) : (
                <>
                  <style>{EXPORT_CSS}</style>
                  <div
                    className="lydie-export mx-auto shadow-sm"
                    style={{ width: SHEET_WIDTH[settings.paper], padding: "18mm", zoom: 0.62 }}
                    // oxlint-disable-next-line react/no-danger -- app.editor.toHtml's safe HTML
                    dangerouslySetInnerHTML={{
                      __html: pageFragment(loaded.page, loaded.body, layout, app.editor.escapeHtml),
                    }}
                  />
                </>
              ))}
          </div>
        </div>
        {browserPdf && (
          <p className="mt-3 text-xs text-gray-500">
            The browser’s print dialog opens: choose “Save as PDF” there.
          </p>
        )}
        {error !== undefined && (
          <p role="alert" className="mt-3 text-sm text-red-600">
            {message(error)}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" size="sm" onPress={close}>
            Cancel
          </Button>
          {paged && (
            <Button
              variant="secondary"
              size="sm"
              isPending={print.pending}
              isDisabled={loaded.kind !== "ready" || busy}
              onPress={() => void print.run()}
            >
              Print…
            </Button>
          )}
          <Button
            size="sm"
            isPending={save.pending}
            isDisabled={loaded.kind !== "ready" || busy}
            onPress={() => void save.run()}
          >
            {browserPdf ? "Save as PDF…" : "Export"}
          </Button>
        </div>
      </Dialog>
    </Modal>
  );
}

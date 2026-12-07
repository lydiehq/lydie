// The text in images and scanned PDFs, recognised on this Mac by Apple's Vision framework
// through the helper `native/ocr.swift` builds (`lydie-ocr`). macOS 15 or later; elsewhere there
// is no recognizer and windows read the text PDFs carry themselves. Nothing leaves the machine.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, sep } from "node:path";

import type { AttachmentTextLine } from "@lydie/contract";
import type { AttachmentTextSource, RecognizedText, TextRecognizer } from "@lydie/runtime";
import { isPdf, keepAttachmentTexts } from "@lydie/runtime";

const IMAGE_TYPE = /^image\/(png|jpe?g|gif|webp|heic|heif|tiff?|bmp|avif)$/i;
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|heic|heif|tiff?|bmp|avif)$/i;
// Vision has stalled for good on some systems (macOS 27): a helper that says nothing for this
// long is stopped, and the file recorded as unreadable.
const IDLE_MS = 60_000;

// `mainDir`: the main bundle's directory (out/main), two levels below native/build; a packaged
// app runs the helper from app.asar.unpacked.
export function helperPath(mainDir: string): string | null {
  if (process.platform !== "darwin") return null;
  const path = join(mainDir, "..", "..", "native", "build", "lydie-ocr").replace(
    `${sep}app.asar${sep}`,
    `${sep}app.asar.unpacked${sep}`,
  );
  return existsSync(path) ? path : null;
}

type HelperLine =
  | { type: "page"; page: number; source: "text-layer" | "ocr"; text: string; lines?: unknown }
  | { type: "done" }
  | { type: "ready" }
  | { type: "error"; message: string };

export type HelperOptions = { idleMs?: number; signal?: AbortSignal };

// Runs the helper once and gives back what it wrote. Rejects when it reports an error, stops
// without finishing, or says nothing for `idleMs`.
export function runHelper(
  path: string,
  mode: "probe" | "image" | "pdf",
  input: Uint8Array | null,
  options: HelperOptions = {},
): Promise<HelperLine[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, [mode], { stdio: ["pipe", "pipe", "ignore"] });
    const lines: HelperLine[] = [];
    let buffered = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const settle = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve(lines);
    };
    // Does not wait for the process to be gone: one that hangs may take its time dying.
    const stop = (error: Error) => {
      child.kill("SIGKILL");
      settle(error);
    };
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => stop(new Error("Text recognition stopped responding")),
        options.idleMs ?? IDLE_MS,
      );
    };
    const onAbort = () => stop(new Error("Stopped"));
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    alive();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      alive();
      buffered += chunk;
      let end: number;
      while ((end = buffered.indexOf("\n")) !== -1) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        try {
          lines.push(JSON.parse(line) as HelperLine);
        } catch {
          stop(new Error("Text recognition wrote something unreadable"));
        }
      }
    });
    child.on("error", settle);
    child.on("close", (code) => {
      const reported = lines.find((line) => line.type === "error");
      if (reported?.type === "error") settle(new Error(reported.message));
      else if (code !== 0) settle(new Error(`Text recognition exited with code ${code}`));
      else settle(null);
    });
    // A helper that exits early (not a PDF) closes its end: that is its error to report.
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? undefined);
  });
}

export async function canRecognize(path: string): Promise<boolean> {
  try {
    return (await runHelper(path, "probe", null, { idleMs: 10_000 })).some(
      (line) => line.type === "ready",
    );
  } catch {
    return false;
  }
}

const isImage = (file: { contentType: string; filename: string }) =>
  IMAGE_TYPE.test(file.contentType) || IMAGE_NAME.test(file.filename);

function linesOf(value: unknown): AttachmentTextLine[] {
  if (!Array.isArray(value)) return [];
  const lines: AttachmentTextLine[] = [];
  for (const item of value as { text?: unknown; box?: unknown; confidence?: unknown }[]) {
    const box = Array.isArray(item.box)
      ? item.box.map((n) => Math.round(Number(n) * 1e4) / 1e4)
      : [];
    if (typeof item.text !== "string" || box.length !== 4 || box.some(Number.isNaN)) continue;
    lines.push({
      text: item.text,
      box: box as [number, number, number, number],
      ...(typeof item.confidence === "number"
        ? { confidence: Math.min(1, Math.max(0, item.confidence)) }
        : {}),
    });
  }
  return lines;
}

export function createVisionRecognizer(
  path: string,
  options: { idleMs?: number } = {},
): TextRecognizer {
  return {
    engine: "apple-vision",
    engineVersion: "1",
    // It reads the text PDFs carry too (PDFKit), so files a window read are taken again, once.
    supersedes: ["pdf-text-layer"],
    accepts: (file) => isPdf(file) || isImage(file),
    async recognize(data, file, { signal }): Promise<RecognizedText | null> {
      const written = await runHelper(path, isPdf(file) ? "pdf" : "image", data, {
        ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
        ...(signal ? { signal } : {}),
      });
      if (!written.some((line) => line.type === "done")) {
        throw new Error("Text recognition stopped before the end of the file");
      }
      const pages = written.flatMap((line) => {
        if (line.type !== "page") return [];
        const lines = line.source === "ocr" ? linesOf(line.lines) : [];
        return [
          {
            page: line.page,
            text: line.text,
            ...(lines.length ? { lines } : {}),
            source: line.source,
          },
        ];
      });
      if (pages.length === 0) return null;
      return {
        source: pages.some((page) => page.source === "ocr") ? "ocr" : "text-layer",
        pages: pages.map(({ source: _source, ...page }) => page),
      };
    },
  };
}

// The recognizer of this machine, found once: null where there is none (not a Mac, an older
// macOS, a build without the helper).
export function findRecognizer(mainDir: string): () => Promise<TextRecognizer | null> {
  let found: Promise<TextRecognizer | null> | null = null;
  return () =>
    (found ??= (async () => {
      const path = helperPath(mainDir);
      return path && (await canRecognize(path)) ? createVisionRecognizer(path) : null;
    })());
}

// Reads a workspace's files in the main process while its database is open. Returns how to stop.
export function recognizeTexts(
  source: AttachmentTextSource,
  recognizer: TextRecognizer,
  onFilesChanged: (listener: () => void) => () => void,
): () => void {
  return keepAttachmentTexts(source, recognizer, {
    onFilesChanged,
    onError: (error) => console.warn("[text-recognition]", error),
  });
}

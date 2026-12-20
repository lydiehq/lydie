// What the native editor's views tell the dev-only probe (plume-probe.ts), which is the only
// thing that sets `globalThis.__plumeProbe`. Without it these hooks do nothing.
import type { EditorFormatState, EditorWebViewRef } from "./index";

export type ProbeStep = { op: string; text?: string; at?: "start" | "end" };

export type ProbeView = {
  probe(steps: ProbeStep[]): Promise<{
    keys: string[];
    texts: string[];
    loads: number;
    reports: number;
    caretBottom: number | null;
    keyboardTop: number | null;
    focused: boolean;
    mismatch: string | null;
    failures: string[];
  }>;
  handle: EditorWebViewRef;
};

// What the editor views tell the probe, through `globalThis.__plumeProbe`, which only the probe
// sets.
export type ProbeHooks = {
  attach(docId: string, view: ProbeView): void;
  format(state: EditorFormatState): void;
  // The view reported its document (before the save).
  document(docId: string, json: string): void;
  // The page asked the editor to report its edits (leaving the screen).
  flushed(event: string): void;
};

export function probeHooks(): ProbeHooks | undefined {
  return (globalThis as { __plumeProbe?: ProbeHooks }).__plumeProbe;
}

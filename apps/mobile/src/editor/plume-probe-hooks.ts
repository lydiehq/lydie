// What the native editor's views tell the dev-only probe (plume-probe.ts), which is the only
// thing that sets `globalThis.__plumeProbe`. Without it these hooks do nothing.
import type { EditorFormatState, EditorWebViewRef } from "./index";

export type ProbeStep = {
  // "typeLater" types by itself after the answer, a key every 20 ms (`timings.typedAt`).
  op: string;
  text?: string;
  at?: "start" | "end";
  from?: number;
  length?: number;
};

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
    images: string[];
    insetTop: number;
    placeholder: boolean;
    sheet: string | null;
    typeahead: { trigger: string; query: string } | null;
    timings: Record<string, number>;
    atoms: { type: string; attrs: Record<string, unknown> }[][];
  }>;
  handle: EditorWebViewRef;
  // The engine's whole document, as the fallback save asks for it.
  document(): Promise<{ id: string; json: string } | null>;
};

export type ProbeRow = { title: string; place: string | null; pick: () => void };

// What the editor views tell the probe, through `globalThis.__plumeProbe`, which only the probe
// sets.
export type ProbeHooks = {
  // A hosted page's view is there, and its page not yet open in it.
  mounted?(docId: string, view: Pick<ProbeView, "probe">): void;
  attach(docId: string, view: ProbeView): void;
  format(state: EditorFormatState): void;
  // The view reported its document (before the save).
  document(docId: string, json: string): void;
  // The page asked the editor to report its edits (leaving the screen).
  flushed(event: string): void;
  // How long a step took on this side, and what it carried.
  timing(name: string, ms: number, bytes?: number): void;
  // A tapped link: a page found ("page"), none ("missing", with the haptic warning) or a URL.
  linked(result: string): void;
  typeahead(state: { trigger: string; query: string } | null): void;
  // The rows the `[[` or `/` list shows, each with what a tap on it does.
  rows(rows: ProbeRow[]): void;
  error(message: string): void;
};

export function probeHooks(): ProbeHooks | undefined {
  return (globalThis as { __plumeProbe?: ProbeHooks }).__plumeProbe;
}

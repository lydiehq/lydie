// The Expo module's view, as the editors of the two kinds of page use it.
import { requireNativeModule, requireNativeView } from "expo";
import type { Ref } from "react";
import type { NativeSyntheticEvent, StyleProp, ViewStyle } from "react-native";

import type { EditorTools, FindReport } from "@/core/editor-tools";
import type { ImageAnswer, ImageRequest } from "@/core/hosted-images";
import type { Replica, ReplicaAnswer, ReplicaConfig } from "@/core/hosted-replica";
import { markOpen } from "@/core/open-marks";

import type { ProbeView } from "./plume-probe-hooks";
import type { PlumeChanges, PlumeDocument, PlumeState } from "./plume-session";
import type { Typeahead } from "./typeahead";

export type NativeRef = {
  // False when it changed nothing.
  command(name: string, args: Record<string, unknown> | null): Promise<boolean>;
  find: EditorTools["find"];
  complete(name: string, args: Record<string, unknown> | null): Promise<boolean>;
  answerImage(request: number, answer: ImageAnswer): Promise<void>;
  probe: ProbeView["probe"];
  // A page of this phone.
  flush(): Promise<PlumeChanges | null>;
  document(): Promise<PlumeDocument | null>;
  // A hosted page.
  openYjs(key: string, documentId: string, config: ReplicaConfig): Promise<ReplicaAnswer>;
  applyYjs(updates: string[]): Promise<ReplicaAnswer>;
  applyAwareness(update: string): Promise<ReplicaAnswer>;
  tickYjs(): Promise<ReplicaAnswer>;
};

type NativeModule = {
  yjsStateVector(key: string): Promise<string>;
  yjsState(key: string, vector: string): Promise<string>;
  closeYjs(key: string): Promise<ReplicaAnswer>;
};

let replicas = 0;

// A hosted page in a view. What is asked as the screen goes is asked of the module: the view may be
// gone, and with it the event that told of the last key pressed.
export function replicaOf(view: NativeRef, documentId: string, onOpen: () => void): Replica {
  const module = requireNativeModule<NativeModule>("Plume");
  const key = `${documentId} ${++replicas}`;
  return {
    async open(config) {
      markOpen(documentId, "encoded");
      const answer = await view.openYjs(key, documentId, config);
      markOpen(documentId, "shown");
      onOpen();
      return answer;
    },
    applyUpdates: (updates) => view.applyYjs(updates),
    applyAwareness: (update) => view.applyAwareness(update),
    tick: () => view.tickYjs(),
    stateVector: () => module.yjsStateVector(key),
    state: (vector) => module.yjsState(key, vector),
    close: () => module.closeYjs(key),
  };
}

export type ImageEvent = NativeSyntheticEvent<{
  request: number;
  id: string;
  src: string;
  fresh: boolean;
}>;

type NativeProps = {
  ref?: Ref<NativeRef>;
  document?: PlumeDocument;
  // `below`: room under the text for what the app puts there.
  insets: { top: number; bottom: number; below?: number };
  editable: boolean;
  beside?: string[];
  placeholder?: string;
  onDocument?: (event: NativeSyntheticEvent<PlumeChanges>) => void;
  onYjs?: (event: NativeSyntheticEvent<ReplicaAnswer>) => void;
  onImage: (event: ImageEvent) => void;
  onTypeahead: (
    event: NativeSyntheticEvent<{
      id: string;
      trigger: Typeahead["trigger"] | null;
      query: string;
    }>,
  ) => void;
  onFind: (event: NativeSyntheticEvent<{ report: FindReport }>) => void;
  onFindAsked: () => void;
  pastesImages: boolean;
  onPasteImages: (event: NativeSyntheticEvent<{ uris: string[] }>) => void;
  onError: (event: NativeSyntheticEvent<{ id: string; message: string }>) => void;
  onState: (event: NativeSyntheticEvent<PlumeState>) => void;
  onScrolled: (event: NativeSyntheticEvent<{ y: number; end: number }>) => void;
  onOpenLink: (
    event: NativeSyntheticEvent<{ id: string; type: string; attrs: Record<string, unknown> }>,
  ) => void;
  style?: StyleProp<ViewStyle>;
};

export const PlumeNativeView = requireNativeView<NativeProps>("Plume");

export type ResolveImage = (request: ImageRequest) => Promise<ImageAnswer>;

async function answerTo(
  resolve: ResolveImage | undefined,
  request: ImageRequest,
): Promise<ImageAnswer> {
  // Without a workspace to ask, only an address that says it all.
  if (!resolve)
    return /^(?:https:|data:image\/)/i.test(request.src)
      ? { kind: "url", url: request.src }
      : { kind: "missing" };
  try {
    return await resolve(request);
  } catch (error) {
    console.warn("Image", error);
    return { kind: "later" };
  }
}

// Answers the view where an image loads from.
export async function answerImage(
  view: NativeRef | null,
  resolve: ResolveImage | undefined,
  { nativeEvent: { request, id, src, fresh } }: ImageEvent,
): Promise<void> {
  const answer = await answerTo(resolve, { documentId: id, src, fresh });
  // The view may have gone meanwhile.
  await view?.answerImage(request, answer).catch(() => {});
}

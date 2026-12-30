// What the contracts are written with, and the parts more than one screen has.
import { z } from "zod";

// Null and left out are the same thing: Swift and Kotlin leave a null out when they write one.
export const maybe = <T extends z.ZodType>(schema: T) => schema.nullable().default(null);

export const named = <T extends z.ZodType>(id: string, schema: T): T => schema.meta({ id }) as T;

export const act = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ type: z.literal(type), ...shape });

export const HapticStyle = named("HapticStyle", z.enum(["selection", "light", "success"]));
export const ToastStyle = named("ToastStyle", z.enum(["info", "success", "error"]));

// Gone: what a sheet is about is no longer there. Failed: it could not be read, so nobody knows.
export const SheetPhase = named("SheetPhase", z.enum(["loading", "ready", "gone", "failed"]));
export const StepBy = named("Step", z.enum(["up", "down"]));

export const haptic = act("haptic", { style: HapticStyle });
export const toastTiming = {
  durationMs: maybe(z.int()).describe("How long it shows; a screen reader's shows longer."),
  key: maybe(z.string()).describe("One that shows and has the same key is replaced in its place."),
};
export const toast = act("toast", {
  style: ToastStyle,
  message: z.string(),
  detail: maybe(z.string()),
  undo: maybe(named("ToastUndo", z.object({ step: z.string(), label: z.string() }))).describe(
    "A button that takes it back: the action `undoStep`, also once the screen has closed.",
  ),
  ...toastTiming,
});
// A refusal comes as a toast that says why.
export const undoStep = act("undoStep", { step: z.string().describe("Of the toast's `undo`.") });
// A question with two answers. Whichever is given comes back as `answer`; a question that is
// dismissed was answered no.
export const confirm = act("confirm", {
  ask: z.string(),
  message: z.string(),
  detail: maybe(z.string()),
  confirm: z.string().describe("What yes is called."),
  destructive: z.boolean(),
});
export const answer = act("answer", { ask: z.string(), yes: z.boolean() });

// A row is a page of a collection.
export const PageKind = named("PageKind", z.enum(["page", "collection", "row"]));
export type PageKind = z.output<typeof PageKind>;

export const pageFace = {
  id: z.string(),
  title: z.string(),
  icon: maybe(z.string()).describe("As the page has it: an emoji, or `set:name:color`."),
};

export const rowMenu = maybe(z.string()).describe(
  "Which of the State's `menus` a hold and a swipe offer; what is chosen goes to the screen `rowActions`. Null: none, or not known yet.",
);

export const Crumb = named("Crumb", z.object({ ...pageFace, collection: z.boolean() }));
export type Crumb = z.output<typeof Crumb>;

export const PageHit = named(
  "PageHit",
  z.object({
    ...pageFace,
    collection: z.boolean(),
    where: maybe(z.string()).describe("The way to it, in one line."),
    snippet: z
      .array(
        named(
          "SnippetPart",
          z.object({ text: z.string(), marked: z.boolean().describe("What was searched for.") }),
        ),
      )
      .describe("Of its text; empty where only the title matched."),
    menu: rowMenu,
  }),
);
export type PageHit = z.output<typeof PageHit>;

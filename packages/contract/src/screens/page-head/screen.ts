import { cutText } from "../../cut-text.ts";
import { isSheet } from "../../database/index.ts";
import { newPageInside, renamePage, UNTITLED } from "../pages/actions.ts";
import type { PagePorts } from "../pages/actions.ts";
import { faceOf } from "../pages/kind.ts";
import { placesOf } from "../pages/places.ts";
import { failed } from "../pages/questions.ts";
import { createScreen } from "../screen.ts";
import type { Screen } from "../screen.ts";
import type {
  PageHeadAction,
  PageHeadEffect,
  PageHeadState,
  PagePropertiesAction,
  PagePropertiesEffect,
  PagePropertiesState,
} from "./contract.ts";
import { coverOf } from "./cover.ts";
import { createLines } from "./lines.ts";
import { createPageValues, unread } from "./page.ts";
import type { PageValuesPorts } from "./page.ts";
import { allProperties, headProperties } from "./values.ts";

export type PageHeadPorts = PagePorts & PageValuesPorts;
export type PageHeadScreen = Screen<PageHeadState, PageHeadAction, PageHeadEffect>;
export type PagePropertiesScreen = Screen<
  PagePropertiesState,
  PagePropertiesAction,
  PagePropertiesEffect
>;

// A title is written once the typing stops for so long, or its field is left.
const SAVE_MS = 300;
const LONGEST_TITLE = 255;

const NONE: PageHeadState = {
  phase: "loading",
  message: null,
  content: "text",
  canEdit: false,
  canAddInside: false,
  inside: null,
  title: "",
  titleText: "",
  placeholder: UNTITLED,
  icon: null,
  cover: null,
  properties: [],
  more: null,
};

export function pageHeadScreen(id: string, ports: PageHeadPorts): PageHeadScreen {
  const { tree, hosted, wait } = ports;
  return createScreen<PageHeadState, PageHeadAction, PageHeadEffect>(({ send, changed }) => {
    const values = createPageValues(id, ports, changed);
    const { asker } = values;
    const lines = createLines(id, values, { writer: ports.writer, send, changed });

    // The title as it is typed; null: what the store says. Once its field is left it stands until the
    // store has it, so the old one never flashes.
    let draft: string | null = null;
    let unsaved = false;
    let left: { was: string } | null = null;
    let cancel = () => {};
    const stored = () => {
      const title = values.page().document?.title ?? "";
      return title === UNTITLED ? "" : title;
    };
    const drop = () => {
      draft = null;
      left = null;
      changed();
    };
    const save = async () => {
      cancel();
      if (!unsaved || draft === null) return;
      unsaved = false;
      await renamePage(ports, id, draft);
    };
    const saveOrDrop = () => {
      const typed = draft;
      const was = stored();
      save().then(
        () => {
          // Typed again since: that edit has its own save.
          if (typed === null || draft !== typed || !left) return;
          const now = stored();
          if (now !== was || now === typed.trim()) drop();
          else left = { was };
        },
        (error: unknown) => {
          failed(send, "Could not rename the page")(error);
          if (draft === typed) drop();
        },
      );
    };
    const titleNow = () => {
      const now = stored();
      if (left && now !== left.was) {
        draft = null;
        left = null;
      }
      return draft ?? now;
    };

    // Its height follows from the page, whether it is a collection and which one it is in.
    const isReady = () =>
      values.page().document !== undefined &&
      !asker.ask("definition", { id }).isLoading &&
      !values.parent().isLoading;
    const isRecord = () => {
      const { definition } = values.parent();
      return definition !== undefined && isSheet(definition.database.config);
    };
    const content = (): PageHeadState["content"] =>
      asker.ask("definition", { id }).data[0] ? "collection" : isRecord() ? "record" : "text";
    const shown = () => {
      const { document } = values.page();
      const { definition } = values.parent();
      return document && definition
        ? // A record is its values: there is no text for them to push down.
          headProperties(definition, document, isRecord() ? Infinity : undefined)
        : { shown: [], more: 0 };
    };

    // A second tap while the first page is being made would make two.
    let making = false;
    const addInside = () => {
      if (making) return;
      making = true;
      send({ type: "haptic", style: "selection" });
      newPageInside(ports, id)
        .then(
          (made) => {
            send({ type: "openPage", page: made.id, isNew: true });
            if (made.withoutText)
              send({
                type: "toast",
                style: "info",
                message: "Made from the template, without its text",
                detail: "Add it on the web.",
              });
          },
          failed(send, "Could not make a page"),
        )
        .finally(() => {
          making = false;
        });
    };

    return {
      state() {
        const { document, isLoading, error } = values.page();
        if (error) return { ...NONE, phase: "failed", message: unread(error) };
        if (!document)
          return isLoading
            ? NONE
            : { ...NONE, phase: "gone", message: "This page is not on this device" };
        if (!isReady()) return NONE;
        const canEdit = values.canEdit();
        const place = placesOf(asker.ask("paths", { ids: [id] }).data, tree).get(id)?.place;
        const { shown: properties, more } = shown();
        const { title, icon } = faceOf(document);
        return {
          phase: "ready",
          message: null,
          content: content(),
          canEdit,
          canAddInside: canEdit && content() === "text",
          inside: place
            ? (place.above.at(-1)?.title ?? place.section ?? (hosted ? "Lydie Cloud" : "Notes"))
            : null,
          title,
          titleText: titleNow(),
          placeholder: UNTITLED,
          icon,
          cover: coverOf(document.properties, hosted),
          properties: lines.lines(properties),
          more: more === 0 ? null : more === 1 ? "1 more property" : `${more} more properties`,
        };
      },
      dispatch(action) {
        switch (action.type) {
          case "typeTitle":
            if (!isReady() || !values.canEdit()) return;
            // A pasted line break would otherwise end up in the title.
            draft = cutText(action.text.replace(/\s*\n\s*/g, " "), LONGEST_TITLE);
            unsaved = true;
            left = null;
            cancel();
            cancel = wait(SAVE_MS, saveOrDrop);
            changed();
            return;
          case "leaveTitle":
            if (draft === null) return;
            left = { was: stored() };
            saveOrDrop();
            return;
          case "showProperties":
            if (shown().more > 0) send({ type: action.type, page: id });
            return;
          case "openMenu":
            if (isReady()) send({ type: action.type, page: id });
            return;
          case "newPageInside":
            if (isReady() && values.canEdit() && content() === "text") addInside();
            return;
          default:
            lines.act(action);
        }
      },
      connect() {
        const offs = [values.connect(), tree.subscribe(changed)];
        return () => {
          // Leaving the page must not lose the last letters.
          save().catch(failed(send, "Could not rename the page"));
          for (const off of offs) off();
        };
      },
    };
  });
}

// Every property of a page: those over its text are only the first of them.
export function pagePropertiesScreen(id: string, ports: PageValuesPorts): PagePropertiesScreen {
  return createScreen<PagePropertiesState, PagePropertiesAction, PagePropertiesEffect>(
    ({ send, changed }) => {
      const values = createPageValues(id, ports, changed);
      const lines = createLines(id, values, { writer: ports.writer, send, changed });
      return {
        state() {
          const { document } = values.page();
          const { definition } = values.parent();
          if (!document || !definition) return { ...values.without(), properties: [] };
          return {
            phase: "ready",
            message: null,
            properties: lines.lines(allProperties(definition, document)),
          };
        },
        dispatch: (action) => lines.act(action),
        connect: () => values.connect(),
      };
    },
  );
}

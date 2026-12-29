import type { Tree } from "@lydie/plume";
import * as Y from "yjs";

const lastWord = (text: Y.XmlText) =>
  Y.createRelativePositionFromTypeIndex(text, text.length, -1).item;

// What Yjs had before a change, and what that deleted.
export type Since = { state: ReadonlyMap<number, number>; isDeleted(id: Y.ID): boolean };

// Several changes may come at once, and what is asked is asked of all of them.
export function sinceBefore(before: Since | undefined, transaction: Y.Transaction): Since {
  const isDeleted = (id: Y.ID) => Y.isDeleted(transaction.deleteSet, id);
  return before
    ? { state: before.state, isDeleted: (id) => before.isDeleted(id) || isDeleted(id) }
    : { state: transaction.beforeState, isDeleted };
}

// A page's elements for `holdSelection`; `since` is what there was before the change. packages/editor/src/extensions/shared-content.ts has the web editor's.
export function treeOf(
  page: Pick<Y.XmlFragment, "toArray"> & { doc: Y.Doc | null },
  since?: Since,
): Tree<Y.XmlElement> {
  const { store } = page.doc!;
  const isDeleted = ({ client, clock }: Y.ID) => {
    const item = Y.getItem(store, Y.createID(client, clock));
    return !(item instanceof Y.Item) || item.deleted;
  };
  const texts = (element: Y.XmlElement): Y.XmlText[] =>
    element
      .toArray()
      .flatMap((child) =>
        child instanceof Y.XmlText
          ? child.length
            ? [child]
            : []
          : child instanceof Y.XmlElement
            ? texts(child)
            : [],
      );
  const isAfter = ({ client, clock }: Y.ID) => clock >= (since?.state.get(client) ?? 0);
  const elementOf = ({ content }: Y.Item) =>
    content instanceof Y.ContentType && content.type instanceof Y.XmlElement ? content.type : null;
  return {
    children: (of) => (of ?? page).toArray().filter((child) => child instanceof Y.XmlElement),
    name: (of) => of.nodeName,
    parent(of) {
      const item = of._item;
      if (!item || item.deleted) return undefined;
      return (item.parent as unknown) === page ? null : (item.parent as Y.XmlElement);
    },
    latest(of) {
      let item = of._item;
      while (item?.redone) item = Y.getItem(store, item.redone) as Y.Item;
      return item && item !== of._item && item.content instanceof Y.ContentType
        ? (item.content.type as Y.XmlElement)
        : of;
    },
    letters(of) {
      const all = texts(of);
      const [first, last] = [all[0], all.at(-1)];
      if (!first || !last) return [];
      const start = Y.createRelativePositionFromTypeIndex(first, 0).item;
      return [start, lastWord(last)].filter((id) => id !== null);
    },
    isGone: (letter) => isDeleted(letter as Y.ID),
    before(of) {
      const item = of._item!;
      let left = item.left;
      while (left && (left.deleted || isAfter(left.id) || !elementOf(left))) left = left.left;
      const parent = item.parent as unknown;
      return {
        parent: parent === page ? null : (parent as Y.XmlElement),
        element: left && elementOf(left),
      };
    },
    isChanged(of) {
      const isTouched = (text: Y.XmlText) => {
        for (let item = text._start; item; item = item.right)
          if (isAfter(item.id) || (item.deleted && since?.isDeleted(item.id))) return true;
        return false;
      };
      const words = (of.toArray() as unknown[]).filter((child) => child instanceof Y.XmlText);
      return isAfter(of._item!.id) || words.some(isTouched);
    },
    isNew(of) {
      const last = texts(of).at(-1);
      const id = (last && lastWord(last)) ?? of._item?.id;
      return id ? isAfter(id) : false;
    },
  };
}

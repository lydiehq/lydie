import type { Tree } from "@lydie/plume";
import * as Y from "yjs";

const lastWord = (text: Y.XmlText) =>
  Y.createRelativePositionFromTypeIndex(text, text.length, -1).item;

// A page's elements for `holdSelection`. packages/editor/src/extensions/shared-content.ts has the web editor's.
export function treeOf(
  page: Pick<Y.XmlFragment, "toArray"> & { doc: Y.Doc | null },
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
  };
}

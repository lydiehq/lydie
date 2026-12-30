// `bun scripts/yjs-undo-order.ts`: Yjs alone, no editor. One person types, undoes, redoes, types into what came
// back, deletes the line and undoes; the text is then in another order for everyone else. Known upstream:
// https://github.com/yjs/yjs/issues/857 (and 823, 794, 699). Exits 0 while Yjs still does it.
import * as Y from "yjs";

const [mine, theirs] = [new Y.Doc(), new Y.Doc()];
mine.clientID = 1;
theirs.clientID = 2;
const page = mine.getXmlFragment("page");
const line = new Y.XmlElement("paragraph");
line.insert(0, [new Y.XmlText("one")]);
page.insert(0, [line, new Y.XmlElement("paragraph")]);

const history = new Y.UndoManager(page, { trackedOrigins: new Set(["me"]) });
const text = () => (page.get(0) as Y.XmlElement).get(0) as Y.XmlText;
const change = (run: () => void) => mine.transact(run, "me");

change(() => text().insert(3, "yz"));
history.undo();
history.redo();
change(() => text().insert(4, "yz"));
change(() => page.delete(0, 1));
history.undo();

Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine));
const shown = [mine, theirs].map((doc) =>
  (doc.getXmlFragment("page").get(0) as Y.XmlElement).toString(),
);
console.log(`mine   ${shown[0]}\ntheirs ${shown[1]}`);
process.exit(shown[0] === shown[1] ? 1 : 0);

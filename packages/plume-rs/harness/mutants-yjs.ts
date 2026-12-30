// Bugs planted in Yjs that the comparison has to find. Two rules are not here, as no session was found
// that shows them: that an equal right origin ends the search for a place (sixty seconds of four people
// at one spot), and that a search marker near by is moved instead of a new one made.
import type { YjsEdit } from "./yjs";

const edit = (find: string, replace: string, count?: number): YjsEdit => ({ find, replace, count });

export const yjsMutants: [name: string, edit: YjsEdit][] = [
  [
    "conflict: the higher client goes first",
    edit("if (o.id.client < this.id.client) {", "if (o.id.client > this.id.client) {"),
  ],
  [
    "conflict: one before the origin is not passed",
    edit("if (!conflictingItems.has(getItem(transaction.doc.store, o.origin))) {", "if (false) {"),
  ],
  [
    "item: a value set at the same time stays beside the last",
    edit("|| (this.parentSub !== null && this.right !== null)) {", ") {"),
  ],
  [
    "item: the value before is not deleted",
    edit(
      "if (this.left !== null) {\n          // this is the current attribute value of parent. delete right\n          this.left.delete(transaction);\n        }",
      "",
    ),
  ],
  [
    "item: what goes in a deleted type stays",
    edit(
      "if ((/** @type {AbstractType<any>} */ (this.parent)._item !== null && /** @type {AbstractType<any>} */ (this.parent)._item.deleted) ||",
      "if (",
    ),
  ],
  [
    "item: joined whatever is right of it",
    edit("      compareIDs(this.rightOrigin, right.rightOrigin) &&\n", ""),
  ],
  [
    "split: half a surrogate pair stays",
    edit("if (firstCharCode >= 0xD800 && firstCharCode <= 0xDBFF) {", "if (false) {"),
  ],
  [
    "marker: not moved to where typing began",
    edit(
      "while (p.left !== null && p.left.id.client === p.id.client && p.left.id.clock + p.left.length === p.id.clock) {",
      "while (false) {",
    ),
  ],
  ["marker: an insertion at it leaves it", edit("|| (len > 0 && index === m.index)) {", ") {")],
  [
    "marker: on something deleted it stays",
    edit("while (p && (p.deleted || !p.countable)) {", "while (false) {"),
  ],
  [
    "marker: others' changes leave them",
    edit("if (!transaction.local && this._searchMarker) {", "if (false) {"),
  ],
  [
    "list: the end of a deletion does not split",
    edit(
      "if (length < n.length) {\n        getItemCleanStart",
      "if (false) {\n        getItemCleanStart",
    ),
  ],
  [
    "text: formats are put in though they are on",
    edit("if (!equalAttrs(currentVal, val)) {", "if (true) {"),
  ],
  [
    "text: what is there already is not passed",
    edit(
      "const minimizeAttributeChanges = (currPos, attributes) => {",
      "const minimizeAttributeChanges = (currPos, attributes) => {\n  return;",
    ),
  ],
  [
    "text: a format of null is not one to end",
    edit(
      "equalAttrs(attributes[(/** @type {ContentFormat} */ (currPos.right.content)).key] ?? null, /** @type {ContentFormat} */ (currPos.right.content).value)",
      "attributes[(/** @type {ContentFormat} */ (currPos.right.content)).key] === /** @type {ContentFormat} */ (currPos.right.content).value",
    ),
  ],
  [
    "text: deleting leaves formats that say nothing",
    edit(
      "cleanupFormattingGap(transaction, start, currPos.right, startAttrs, currPos.currentAttributes);",
      "",
    ),
  ],
  [
    "text: others' formatting is not tidied",
    edit("transaction._needFormattingCleanup = true;", ""),
  ],
  [
    "text: a deletion beside formats is not tidied",
    edit("cleanupContextlessFormattingGap(t, item);", ""),
  ],
  [
    "text: past the end no lines are put in",
    edit("for (; length > 0; length--) {\n      newlines += '\\n';\n    }", ""),
  ],
  [
    "text: an embed takes the marks around it",
    edit(
      "insertText(transaction, this, pos, embed, attributes || {});",
      "insertText(transaction, this, pos, embed, attributes || Object.fromEntries(pos.currentAttributes));",
    ),
  ],
  [
    "transaction: what was in a deleted type is not joined",
    edit("transaction._mergeStructs.push(item);", "", 2),
  ],
  [
    "transaction: nothing deleted is collected",
    edit("if (doc.gc) {\n        tryGcDeleteSet", "if (false) {\n        tryGcDeleteSet"),
  ],
  [
    "transaction: what a deleted type held keeps its shape",
    edit(
      "replaceStruct(store, this, new GC(this.id, this.length));",
      "this.content = new ContentDeleted(this.length);",
    ),
  ],
  [
    "transaction: splits are not joined again",
    edit("for (let i = mergeStructs.length - 1; i >= 0; i--) {", "for (let i = -1; i >= 0; i--) {"),
  ],
  ["transaction: an id used elsewhere is kept", edit("doc.clientID = generateNewClientId();", "")],
  [
    "deletes: touching ones stay two",
    edit(
      "if (left.clock + left.len >= right.clock) {",
      "if (left.clock + left.len > right.clock) {",
    ),
  ],
  [
    "deletes: those of what is not here are lost",
    edit("addToDeleteSet(unappliedDS, client, clock, clockEnd - clock);", ""),
  ],
  [
    "update: clients in the order they came",
    edit("array.from(sm.entries()).sort((a, b) => b[0] - a[0])", "array.from(sm.entries())"),
  ],
  [
    "update: waiting ones are not tried again",
    edit(
      "if (clock < getState(store, client)) {\n          retry = true;",
      "if (false) {\n          retry = true;",
    ),
  ],
  [
    "update: what waits is not in the state",
    edit("if (doc.store.pendingStructs) {\n    updates.push", "if (false) {\n    updates.push"),
  ],
  [
    "update: two that wait are not put together",
    edit("pending.update = mergeUpdatesV2([pending.update, restStructs.update]);", ""),
  ],
  [
    "merge: a gap is not told",
    edit(
      "const struct = new Skip(createID(firstClient, currWrite.struct.id.clock + currWrite.struct.length), diff);",
      "const struct = new GC(createID(firstClient, currWrite.struct.id.clock + currWrite.struct.length), diff);",
    ),
  ],
  ["merge: what overlaps is not cut", edit("curr = sliceStruct(curr, diff);", "")],
  [
    "merge: an older update's next one is taken over a gap",
    edit(
      "(iterated && curr.id.clock > currWrite.struct.id.clock + currWrite.struct.length)",
      "false",
    ),
  ],
  [
    "diff: the first struct is whole",
    edit(
      "writeStructToLazyStructWriter(lazyStructWriter, curr, math.max(svClock - curr.id.clock, 0));",
      "writeStructToLazyStructWriter(lazyStructWriter, curr, 0);",
    ),
  ],
  [
    "vector of an update: gaps count",
    edit(
      "if (curr.constructor === Skip) {\n        stopCounting = true;",
      "if (false) {\n        stopCounting = true;",
    ),
  ],
  [
    "content: a subdocument's options are dropped",
    edit("encoder.writeAny(this.opts);", "encoder.writeAny({});"),
  ],
  ["content: undefined in JSON is null", edit("if (c === 'undefined') {", "if (false) {")],
  [
    "undo: every change is a step",
    edit("this.lastChange > 0 && now - this.lastChange < this.captureTimeout", "false"),
  ],
  [
    "undo: a change at the limit is still the last step's",
    edit(
      "now - this.lastChange < this.captureTimeout",
      "now - this.lastChange <= this.captureTimeout",
    ),
  ],
  [
    "undo: what others do is taken back too",
    edit(
      "(!this.trackedOrigins.has(transaction.origin) && (!transaction.origin || !this.trackedOrigins.has(transaction.origin.constructor)))",
      "false",
    ),
  ],
  ["undo: a change leaves what can be redone", edit("this.clear(false, true);", "")],
  ["undo: what it may need again is collected", edit("keepItem(item, true);", "")],
  [
    "undo: what holds children goes before them",
    edit(
      "for (let i = itemsToDelete.length - 1; i >= 0; i--) {\n        const item",
      "for (let i = 0; i < itemsToDelete.length; i++) {\n        const item",
    ),
  ],
  ["undo: no filter", edit("if (undoManager.deleteFilter(item)) {", "if (true) {")],
  [
    "undo: what came and went in one step comes back",
    edit("!isDeleted(stackItem.insertions, struct.id)", "true"),
  ],
  [
    "undo: a step that changes nothing is one",
    edit(
      "undoManager.currStackItem = performedChange ? stackItem : null;",
      "undoManager.currStackItem = stackItem;",
    ),
  ],
  [
    "undo: what was put back is not found to delete",
    edit("if (struct.redone !== null) {", "if (false) {"),
  ],
  [
    "redo: what holds it is not put back first",
    edit(
      "(!redoitems.has(parentItem) || redoItem(transaction, parentItem, redoitems, itemsToDelete, ignoreRemoteMapChanges, um) === null)",
      "true",
    ),
  ],
  [
    "redo: a name others set is set again",
    edit("if (left && left.right !== null) {", "if (false) {"),
  ],
  [
    "redo: its neighbours are not followed",
    edit(
      "leftTrace = leftTrace.redone === null ? null : getItemCleanStart(transaction, leftTrace.redone);",
      "leftTrace = null;",
    ),
  ],
  [
    "events: the way counts what is gone",
    edit("if (!c.deleted && c.countable) {", "if (c.countable) {"),
  ],
  [
    "events: a name set twice is only new",
    edit("while (prev !== null && this.adds(prev)) {", "while (false) {"),
  ],
  [
    "events: what came and went is told",
    edit("if (this.deletes(item) && !this.adds(item)) {", "if (this.deletes(item)) {"),
  ],
  [
    "events: a text's old formats are not known",
    edit("oldAttributes.set(key, value);\n                const attr", "const attr"),
  ],
  [
    "events: a retain at the end is told",
    edit("if (lastOp.retain !== undefined && lastOp.attributes === undefined) {", "if (false) {"),
  ],
  [
    "place: what is before it is not what it stays with",
    edit("(res.diff + (assoc >= 0 ? 0 : 1))", "res.diff"),
  ],
  [
    "place: past the end it is lost",
    edit(
      "return createRelativePosition(type, t.lastId, assoc)",
      "return createRelativePosition(type, null, assoc)",
    ),
  ],
  [
    "place: what an undo put back is not followed",
    edit(
      "const res = followUndoneDeletions ? followRedone(store, rightID) : getItemWithOffset(store, rightID);",
      "const res = getItemWithOffset(store, rightID);",
    ),
  ],
  [
    "place: the end of a type is its start",
    edit("      index = type._length;", "      index = 0;"),
  ],
];

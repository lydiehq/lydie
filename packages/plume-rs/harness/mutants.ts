import type { Edit } from "./modules";

// Bugs a port could have, one per copy of ProseMirror. The harness must find every one: a bug it
// misses is a hole in the generators.
export const mutants: { [name: string]: Edit[] } = {
  "StepMap.map: a deletion's end counts as inside it": [
    {
      file: "transform",
      find: "let side = !oldSize ? assoc : pos == start ? -1 : pos == end ? 1 : assoc;",
      replace: "let side = !oldSize ? assoc : pos == start ? -1 : assoc;",
    },
  ],
  "StepMap.map: the wrong side at an insertion": [
    {
      file: "transform",
      find: "let result = start + diff + (side < 0 ? 0 : newSize);",
      replace: "let result = start + diff + (side <= 0 || !oldSize ? 0 : newSize);",
    },
  ],
  "StepMap: deleted ignores assoc": [
    {
      file: "transform",
      find: "if (assoc < 0 ? pos != start : pos != end)",
      replace: "if (pos != start)",
    },
  ],
  "StepMap.recover: ignores the ranges before its own": [
    {
      file: "transform",
      find: "for (let i = 0; i < index; i++)\n                diff +=",
      replace: "for (let i = 1; i < index; i++)\n                diff +=",
    },
  ],
  "Mapping.appendMapping: mirrors off by one": [
    {
      file: "transform",
      find: "mirr >= mapping.from ? startSize + (mirr - mapping.from) : undefined",
      replace: "mirr > mapping.from ? startSize + (mirr - mapping.from) : undefined",
    },
  ],
  "Mapping.invert: maps in the order they were": [
    {
      file: "transform",
      find: "this.appendMap(mapping._maps[i].invert(), mirr);",
      replace: "this.appendMap(mapping._maps[mapping.from + mapping.to - 1 - i].invert(), mirr);",
    },
  ],
  "dfa: states sorted upwards": [
    {
      file: "model",
      find: "function cmp(a, b) { return b - a; }",
      replace: "function cmp(a, b) { return a - b; }",
    },
  ],
  "nfa: a choice's branches in the other order": [
    {
      file: "model",
      find: "return expr.exprs.reduce((out, expr) => out.concat(compile(expr, from)), []);",
      replace:
        "return [...expr.exprs].reverse().reduce((out, expr) => out.concat(compile(expr, from)), []);",
    },
  ],
  "content range: {n,m} takes m - 1": [
    {
      file: "model",
      find: "for (let i = expr.min; i < expr.max; i++) {",
      replace: "for (let i = expr.min; i < expr.max - (expr.max > 2 ? 1 : 0); i++) {",
    },
  ],
  "fillBefore: fills with types that need attributes": [
    {
      file: "model",
      find: "if (!(type.isText || type.hasRequiredAttrs()) && seen.indexOf(next) == -1) {",
      replace: "if (!type.isText && seen.indexOf(next) == -1) {",
    },
  ],
  "findWrapping: does not check that the wrapper may end": [
    {
      file: "model",
      find: "(!current.type || next.validEnd)",
      replace: "true",
    },
  ],
  "Mark.addToSet: equal ranks in the other order": [
    {
      file: "model",
      find: "if (!placed && other.type.rank > this.type.rank) {",
      replace: "if (!placed && other.type.rank >= this.type.rank) {",
    },
  ],
  "Mark.addToSet: keeps a mark that excludes the new one": [
    {
      file: "model",
      find: "else if (other.type.excludes(this.type)) {\n                return set;",
      replace: "else if (false) {\n                return set;",
    },
  ],
  "ResolvedPos.marks: inclusive false is ignored next to a node": [
    {
      file: "model",
      find: "if (marks[i].type.spec.inclusive === false && (!other || !marks[i].isInSet(other.marks)))",
      replace: "if (marks[i].type.spec.inclusive === false && !other)",
    },
  ],
  "findDiffStart: splits a surrogate pair": [
    {
      file: "model",
      find: "if (j && j < tA.length && j < tB.length && surrogateHigh(tA.charCodeAt(j - 1)) && surrogateLow(tA.charCodeAt(j)))",
      replace: "if (false)",
    },
  ],
  "text nodes are cut on whole code points": [
    {
      file: "model",
      find: "return this.withText(v8InternHack(this.text.slice(from, to)));",
      replace:
        "if (/^[\\uDC00-\\uDFFF]/.test(this.text.slice(from)) && from && to - from > 1) from++;\n        return this.withText(this.text.slice(from, to));",
    },
  ],
  "lone surrogates become U+FFFD": [
    {
      file: "model",
      find: "return schema.text(json.text, marks);",
      replace: "return schema.text(json.text.toWellFormed(), marks);",
    },
  ],
  "Fragment.append: does not join text": [
    {
      file: "model",
      find: "if (last.isText && last.sameMarkup(first)) {",
      replace: "if (last.isText && last.marks == first.marks) {",
    },
  ],
  "Node.slice: openEnd counted from the start": [
    {
      file: "model",
      find: "return new Slice(content, $from.depth - depth, $to.depth - depth);",
      replace: "return new Slice(content, $from.depth - depth, $from.depth - depth);",
    },
  ],
  "replace: content is not checked after a join": [
    {
      file: "model",
      find: "if (!node.type.validContent(content))\n        throw new ReplaceError",
      replace:
        "if (!node.type.contentMatch.matchFragment(content))\n        throw new ReplaceError",
    },
  ],
  "Fitter.openMore: does not open the end": [
    {
      file: "transform",
      find: "if (this.unplaced.size > 1 && maxOpen(content, 1) > openEnd)",
      replace: "if (false)",
    },
  ],
  "Fitter.placeNodes: openStart off by one": [
    {
      file: "transform",
      find: "if (taken > 1 || openStart == 0 || next.content.size) {",
      replace: "if (taken > 1 || openStart <= 1 || next.content.size) {",
    },
  ],
  "Fitter.findFittable: isolating nodes open like others": [
    {
      file: "transform",
      find: "if (node.type.spec.isolating && openEnd <= d) {",
      replace: "if (false) {",
    },
  ],
  "Fitter.placeNodes: marks the parent does not allow stay": [
    {
      file: "transform",
      find: "next.mark(type.allowedMarks(next.marks))",
      replace: "next",
    },
  ],
  "ReplaceAroundStep.map: the gap's end sticks to the wrong side": [
    {
      file: "transform",
      find: "mapping.map(this.gapTo, 1);",
      replace: "mapping.map(this.gapTo, -1);",
    },
  ],
  "ReplaceStep.merge: ignores the open side": [
    {
      file: "transform",
      find: "if (this.from + this.slice.size == other.from && !this.slice.openEnd && !other.slice.openStart) {",
      replace: "if (this.from + this.slice.size == other.from && !this.slice.openEnd) {",
    },
  ],
  "AddMarkStep.invert: forgets the marks it replaced": [
    {
      file: "transform",
      find: "if (!mark.isInSet(added))",
      replace: "if (false)",
    },
  ],
  "deleteRange: covers an isolating parent": [
    {
      file: "transform",
      find: "$from.node(d).type.spec.isolating ||\n            $to.node(d).type.spec.isolating)",
      replace: "false)",
    },
  ],
  "clearIncompatible: \\r\\n is two newlines": [
    {
      file: "transform",
      find: "newline = /\\r?\\n|\\r/g, slice",
      replace: "newline = /\\n|\\r/g, slice",
    },
  ],
  "replaceChild: a new node where nothing changed": [
    {
      file: "model",
      find: "if (current == node)\n            return this;",
      replace: "",
    },
    {
      file: "model",
      find: "if (content == this.content)\n            return this;",
      replace: "",
    },
  ],
  "canSplit: typesAfter from the wrong end": [
    {
      file: "transform",
      find: "let innerType = (typesAfter && typesAfter[typesAfter.length - 1]) || $pos.parent;",
      replace: "let innerType = (typesAfter && typesAfter[0]) || $pos.parent;",
    },
  ],
  "dropPoint: the middle of a node goes after it": [
    {
      file: "transform",
      find: "$pos.pos <= ($pos.start(d + 1) + $pos.end(d + 1)) / 2",
      replace: "$pos.pos < ($pos.start(d + 1) + $pos.end(d + 1)) / 2",
    },
  ],
  "compareDeep: an object with more keys is the same": [
    {
      file: "model",
      find: "for (let p in b)\n            if (!(p in a))\n                return false;",
      replace: "",
    },
  ],
  "TextSelection.map: an anchor in no text stays there": [
    {
      file: "state",
      find: "new TextSelection($anchor.parent.inlineContent ? $anchor : $head, $head)",
      replace: "new TextSelection($anchor, $head)",
    },
  ],
  "NodeSelection.map: a deleted node is still selected": [
    { file: "state", find: "if (deleted)\n            return Selection.near($pos);", replace: "" },
  ],
  "NodeBookmark.map: forgets that the node was deleted": [
    {
      file: "state",
      find: "deleted ? new TextBookmark(pos, pos) : new NodeBookmark(pos)",
      replace: "new NodeBookmark(pos)",
    },
  ],
  "TextSelection.between: leans the other way at one position": [
    { file: "state", find: "bias = dPos >= 0 ? 1 : -1;", replace: "bias = dPos > 0 ? 1 : -1;" },
  ],
  "Selection.replace: looks forward after inline content": [
    {
      file: "state",
      find: "lastParent && lastParent.isTextblock) ? -1 : 1);",
      replace: "lastParent && lastParent.isTextblock) ? 1 : 1);",
    },
  ],
  "Transaction.addStep: stored marks survive a step": [
    {
      file: "state",
      find: "super.addStep(step, doc);\n        this.updated = this.updated & ~UPDATED_MARKS;\n        this.storedMarks = null;",
      replace: "super.addStep(step, doc);",
    },
  ],
  "Transaction.setSelection: stored marks survive it": [
    {
      file: "state",
      find: "this.updated = (this.updated | UPDATED_SEL) & ~UPDATED_MARKS;\n        this.storedMarks = null;",
      replace: "this.updated = this.updated | UPDATED_SEL;",
    },
  ],
  "EditorState: keeps stored marks without a caret": [
    {
      file: "state",
      find: "return state.selection.$cursor ? tr.storedMarks : null;",
      replace: "return tr.storedMarks;",
    },
  ],
  "Transaction.insertText: takes the marks before a range": [
    {
      file: "state",
      find: "marks = to == from ? $from.marks() : $from.marksAcross(this.doc.resolve(to));",
      replace: "marks = $from.marks();",
    },
  ],
  "replaceSelectionWith: ignores the stored marks": [
    {
      file: "state",
      find: "node = node.mark(this.storedMarks || (selection.empty",
      replace: "node = node.mark((selection.empty",
    },
  ],
  "applyTransaction: a later plugin misses the first transaction": [
    {
      file: "state",
      find: "{ state: this, n: 0 });",
      replace: "{ state: newState, n: trs.length });",
    },
  ],
  "AllSelection.replace: deletes as text does": [
    {
      file: "state",
      find: "if (content == Slice.empty) {\n            tr.delete(0, tr.doc.content.size);",
      replace: "if (false) {\n            tr.delete(0, tr.doc.content.size);",
    },
  ],
  "history: a pause of just the delay starts a new event": [
    {
      file: "history",
      find: "history.prevTime < (tr.time || 0) - options.newGroupDelay",
      replace: "history.prevTime <= (tr.time || 0) - options.newGroupDelay",
    },
  ],
  "history: a change right beside the last is not adjacent": [
    {
      file: "history",
      find: "start <= prevRanges[i + 1] && end >= prevRanges[i]",
      replace: "start < prevRanges[i + 1] && end >= prevRanges[i]",
    },
  ],
  "history: compositions do not hold an event together": [
    { file: "history", find: "history.prevComposition != composition &&", replace: "true &&" },
  ],
  "history: a new change leaves the redos": [
    {
      file: "history",
      find: "Branch.empty, prevRanges, tr.time",
      replace: "history.undone, prevRanges, tr.time",
    },
  ],
  "history: closing it keeps the last time": [
    {
      file: "history",
      find: "if (tr.getMeta(closeHistoryKey))\n        history = new HistoryState(history.done, history.undone, null, 0, -1);",
      replace:
        "if (tr.getMeta(closeHistoryKey))\n        history = new HistoryState(history.done, history.undone, null, history.prevTime, history.prevComposition);",
    },
  ],
  "history: others' changes do not reach the redos": [
    {
      file: "history",
      find: "history.undone.addMaps(tr.mapping.maps), mapRanges",
      replace: "history.undone, mapRanges",
    },
  ],
  "history: the last ranges do not follow others' changes": [
    {
      file: "history",
      find: "history.undone.addMaps(tr.mapping.maps), mapRanges(history.prevRanges, tr.mapping)",
      replace: "history.undone.addMaps(tr.mapping.maps), history.prevRanges",
    },
  ],
  "Branch.popEvent: undone steps are no mirrors": [
    {
      file: "history",
      find: "addAfter.push(new Item(map, undefined, undefined, addAfter.length + addBefore.length));",
      replace: "addAfter.push(new Item(map));",
    },
  ],
  "Branch.addTransform: merges past an event's start": [
    {
      file: "history",
      find: "if (this.step && other.step && !other.selection) {",
      replace: "if (this.step && other.step) {",
    },
  ],
  "Branch.addTransform: cuts one event too early": [
    { file: "history", find: "overflow > DEPTH_OVERFLOW", replace: "overflow >= DEPTH_OVERFLOW" },
  ],
  "Branch.rebased: selections are not mapped": [
    {
      file: "history",
      find: "let selection = item.selection && item.selection.map(mapping.slice(iRebased + 1, pos));",
      replace: "let selection = item.selection;",
    },
  ],
  "history: appended changes start their own event": [
    {
      file: "history",
      find: "(!appended && history.prevComposition",
      replace: "(history.prevComposition",
    },
  ],
  "joinBackward: stops at the first empty block": [
    {
      file: "commands",
      find: "if (depth == 1 || $cursor.node(depth - 1).childCount > 1)",
      replace: "if (true)",
    },
  ],
  "deleteBarrier: does not lift to the cut's own depth": [
    {
      file: "commands",
      find: "target != null && target >= $cut.depth",
      replace: "target != null && target > $cut.depth",
    },
  ],
  "splitBlock: the block above keeps its type": [
    {
      file: "commands",
      find: "if (!atEnd && atStart && $from.node(splitDepth).type != deflt) {",
      replace: "if (false) {",
    },
  ],
  "liftEmptyBlock: never splits the parent": [
    {
      file: "commands",
      find: "if ($cursor.depth > 1 && $cursor.after() != $cursor.end(-1)) {",
      replace: "if (false) {",
    },
  ],
  "createParagraphNear: always after": [
    {
      file: "commands",
      find: "(!$from.parentOffset && $to.index() < $to.parent.childCount ? $from : $to).pos",
      replace: "$to.pos",
    },
  ],
  "toggleMark: marks the space at the end": [
    { file: "commands", find: "to -= spaceEnd;", replace: "" },
  ],
  "toggleMark: white space without the mark counts": [
    { file: "commands", find: "!(node.isText && /^", replace: "!(false && /^" },
  ],
  "autoJoin: joins nodes of two types": [
    {
      file: "commands",
      find: "before.type == after.type && isJoinable",
      replace: "isJoinable",
    },
  ],
  "wrapInList: does not join the list above": [
    { file: "schema-list", find: "doJoin = true;", replace: "" },
  ],
  "splitListItem: opens one list too few": [
    {
      file: "schema-list",
      find: "$from.index(-1) ? 1 : $from.index(-2) ? 2 : 3;",
      replace: "$from.index(-1) ? 1 : 2;",
    },
  ],
  "liftListItem: leaves lists of one kind apart": [
    { file: "schema-list", find: "tr.join($after.pos);", replace: "0;" },
  ],
  "sinkListItem: starts a second nested list": [
    {
      file: "schema-list",
      find: "let nestedBefore = nodeBefore.lastChild && nodeBefore.lastChild.type == parent.type;",
      replace: "let nestedBefore = false;",
    },
  ],
};

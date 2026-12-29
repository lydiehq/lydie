// Bugs planted in the Yjs binding and the collab host (`packages/plume-yjs`), one for each rule, that the
// comparison has to find. Not here, as no session was found that shows it: that a mark's ends without text
// under them do not count (`unsupported.rs` has a test), what `isTwin` is for, since commands put
// in copies, and that updates Yjs holds back are applied once more (plume-yjs's own suite has it).
import type { SharedEdits } from "./shared-modules";

type Mutant = [name: string, edits: SharedEdits];
const own = (name: string, file: string, find: string, replace: string, count?: number): Mutant => [
  name,
  { binding: [{ file, find, replace, count }] },
];
const lib =
  (dir: string) => (name: string, file: string, find: string, replace: string, count?: number) =>
    own(name, `y-tiptap/lib/utils/${dir}/${file}.ts`, find, replace, count);
const conversion = lib("conversion");
const reconciliation = lib("reconciliation");
const places = lib("positions");
const binding = (name: string, find: string, replace: string, count?: number) =>
  own(name, "binding.ts", find, replace, count);
const host = (name: string, find: string, replace: string, count?: number) =>
  own(name, "collab-host.ts", find, replace, count);
const held = (name: string, find: string, replace: string): Mutant => [
  `held: ${name}`,
  { plume: [{ file: "held-selection.ts", find, replace }] },
];
const awareness = (name: string, find: string, replace: string, count?: number) =>
  own(name, "awareness.ts", find, replace, count);
const reasons = (name: string, find: string, replace: string) =>
  own(name, "unsupported.ts", find, replace);

export const sharedMutants: Mutant[] = [
  conversion(
    "marks: those that overlap have one name",
    "marksToAttributes",
    "isOverlapping ?",
    "false ?",
  ),
  conversion(
    "marks: the hash is not folded",
    "hashOfJSON",
    "digest[i % hashBytes] = digest[i % hashBytes] ^ digest[i];",
    "",
  ),
  conversion(
    "marks: their hash is of the attributes",
    "marksToAttributes",
    "mark.toJSON()",
    "mark.attrs",
  ),
  conversion(
    "marks: a hash stays in the name",
    "yattr2markname",
    "?.[1] ?? attrName",
    "?.[0] ?? attrName",
  ),
  conversion(
    "nodes: null attributes are written",
    "createTypeFromTextOrElementNode",
    "val !== null &&",
    "val !== undefined &&",
  ),
  conversion(
    "nodes: text of two formats is two texts",
    "normalizePNodeContent",
    "i < c.length && tnode.isText;",
    "textNodes.length < 1;",
  ),
  conversion(
    "nodes: a local one is not checked",
    "createNodeFromYElement",
    "projectedMappings.get(meta.mapping)?.get(el) === cachedSingleNode",
    "true",
  ),
  conversion(
    "nodes: an equal one is a new one",
    "createNodeFromYElement",
    "if (cachedSingleNode?.eq(node)) {",
    "if (false) {",
  ),
  conversion(
    "guard: skipped content is not looked at again",
    "createNodeFromYElement",
    "if (hasSkippedChild && meta.reportInvalidContent) {",
    "if (false) {",
  ),
  conversion(
    "repair: a text that does not fit stays",
    "createTextNodesFromYText",
    "      deleteYType(text);\n",
    "",
  ),
  conversion(
    "repair: an element that does not fit stays",
    "createNodeFromYElement",
    "    deleteYType(el);\n",
    "",
  ),

  reconciliation(
    "walk: the right is never better",
    "updateYFragment",
    "equalityLeft.equalityFactor < equalityRight.equalityFactor",
    "false",
  ),
  reconciliation(
    "walk: a mapped child says no more than equal content",
    "updateYFragment",
    "equalityLeft.foundMappedChild && !equalityRight.foundMappedChild",
    "false",
  ),
  reconciliation(
    "walk: nor on the right",
    "updateYFragment",
    "!equalityLeft.foundMappedChild && equalityRight.foundMappedChild",
    "false",
  ),
  reconciliation(
    "walk: equal children at the end are written again",
    "updateYFragment",
    "for (; right + left + 1 < minCnt; right++) {",
    "for (; false; right++) {",
  ),
  reconciliation(
    "walk: the text of an emptied block goes",
    "updateYFragment",
    "yChildCnt === 1 && pChildCnt === 0",
    "false",
  ),
  reconciliation(
    "moved: children are not matched by what they are mapped to",
    "reconcileMappedChildren",
    "anchors.length < 2 ||",
    "true ||",
  ),
  reconciliation(
    "moved: those that stayed may cross",
    "findMappedChildAnchors",
    "predecessors[index] = low > 0 ? tails[low - 1] : -1;",
    "predecessors[index] = index - 1;",
  ),
  reconciliation(
    "text: marks that went stay",
    "updateYText",
    "Object.assign({}, nAttrs,",
    "Object.assign({},",
  ),
  reconciliation(
    "text: written anew",
    "updateYText",
    'simpleDiff(str, content.map((c) => c.insert).join(""))',
    '{ index: 0, remove: str.length, insert: content.map((c) => c.insert).join("") }',
  ),
  reconciliation(
    "text: equal marks are written again",
    "equalYTextPText",
    "attributes.length === marks.length &&",
    "!marks.length && !attributes.length &&",
  ),
  reconciliation(
    "attributes: null is a difference",
    "equalAttrs",
    ".filter((key) => pattrs[key] !== null)",
    "",
  ),
  reconciliation(
    "attributes: what is null stays",
    "updateYElementAttributes",
    "      element.removeAttribute(key);\n      continue;",
    "      continue;",
  ),
  reconciliation(
    "attributes: a missing one is written at once",
    "updateYElementAttributes",
    "mapped?.type === node.type &&",
    "false &&",
  ),
  reconciliation(
    "prepended: the line that was there is the new one",
    "preservePrependedTextblock",
    "  if (!retained) {",
    "  if (true) {",
  ),
  reconciliation(
    "prepended: an older document's line is not known",
    "preservePrependedTextblock",
    "{ allowMissingDefaults: true }",
    "{ allowMissingDefaults: false }",
  ),
  reconciliation(
    "prepended: its attributes stay",
    "preservePrependedTextblock",
    "  updateRetainedAttributes(original, before.parent.attrs, after.parent.attrs);\n",
    "",
  ),
  reconciliation(
    "prepended: only the first step counts",
    "preservePrependedTextblock",
    "index < transaction.steps.length;",
    "index < Math.min(1, transaction.steps.length);",
  ),

  places(
    "place: after what is typed there",
    "absolutePositionToRelativePosition",
    "return Y.createRelativePositionFromTypeIndex(n, pos, -1);",
    "return Y.createRelativePositionFromTypeIndex(n, pos, 0);",
  ),
  places(
    "place: in a text that is gone it is its start",
    "relativePositionToAbsolutePosition",
    "if (isMisresolvedTextPosition(y, relPos, absPos)) {",
    "if (false) {",
  ),
  places(
    "place: a block that moved is not followed",
    "findAbsolutePositionAfterStructuralChange",
    "  if (byAll !== null) {",
    "  return null;\n  if (byAll !== null) {",
  ),
  places(
    "place: a caret in another block is right",
    "isMisresolvedAfterStructuralChange",
    "  if ($old.parent.textContent !== $new.parent.textContent) {\n    return true;",
    "  if ($old.parent.textContent !== $new.parent.textContent) {\n    return false;",
  ),
  own(
    "place: a block's first position is in its parent",
    "positions.ts",
    "if (first instanceof Y.XmlText) return Y.createRelativePositionFromTypeIndex(first, 0, -1);",
    "",
  ),

  binding("undo: deletes paragraphs others wrote in", "item.content.type._length === 0", "true"),
  binding(
    "undo: a rule is part of the typing",
    "if (tr.getMeta(INPUT_RULE)) this.undoManager.stopCapturing();",
    "",
  ),
  binding("undo: takes back what is not to be", 'ytr.meta.set("addToHistory", addToHistory);', ""),
  binding(
    "undo: goes on over what is not to be",
    "if (!addToHistory) this.undoManager.stopCapturing();",
    "",
  ),
  binding(
    "undo: a step soon after one has no selection",
    "manager.captureTimeout - 50",
    "manager.captureTimeout + 50",
  ),
  binding(
    "undo: the selection stays where it is",
    "const selection = undoSelection ?? this.beforeSelection;",
    "const selection = this.beforeSelection;",
  ),
  binding(
    "undo: its selection is of this document",
    "const since = undoSelection ? undefined : this.since;",
    "const since = this.since;",
  ),
  binding("undo: a reader can", "!stack.length || !this.session?.editable", "!stack.length"),
  binding("page: the placeholder is written", "!this.initialContentChanged &&", "false &&"),
  binding(
    "page: one emptied by its first change is not written",
    "!this.initialContentChanged && this.type.length === 0",
    "!this.initialContentChanged",
  ),
  own("place: past the page's end is a place", "positions.ts", "at !== null && at > size", "false"),
  binding(
    "page: what is appended to a change from it is not written",
    "if (tr.docChanged && !tr.getMeta(bindingKey)) {",
    'if (tr.docChanged && !tr.getMeta(bindingKey) && !tr.getMeta("appendedTransaction")) {',
  ),
  binding(
    "page: changes from it are written back",
    "tr.docChanged && !tr.getMeta(bindingKey)",
    "tr.docChanged",
  ),
  binding(
    "page: a changed element's copy is not mapped",
    "        this.mapping.set(element, node);\n        if (isLast",
    "        if (isLast",
  ),
  binding(
    "page: a change inside is a new block",
    "if (!node.sameMarkup(old) || node.isLeaf) {",
    "if (true) {",
  ),
  binding("guard: an element is checked once", "      this.supported.delete(type);\n", ""),
  binding(
    "guard: blocks that do not fit the page are shown",
    "nodes.filter((node) => topNodeType.contentMatch.matchType(node.type))",
    "nodes",
  ),
  binding(
    "caret: said while only reading",
    "if (!awareness || !this.focused) return;",
    "if (!awareness) return;",
  ),
  binding("caret: said again though it stayed", "sameSelection(cursor, { anchor, head })", "false"),
  binding(
    "caret: its last place still has the focus",
    "this.writeCursor(current, this.published, false,",
    "this.writeCursor(current, this.published, true,",
  ),
  binding("caret: stays when the focus goes", "ownsCursor ? null : cursor", "cursor"),
  binding(
    "caret: one past the end is not brought back",
    "anchor: Math.min(anchor, max), head: Math.min(head, max)",
    "anchor, head",
  ),
  binding("caret: nobody is nameless", "user.name ??= `User: ${clientId}`;", ""),
  binding(
    "caret: does not follow what others write",
    "    this.notifyCarets();\n  };\n\n  private isInStep",
    "  };\n\n  private isInStep",
  ),

  reasons(
    "reason: an attribute the schema lacks is nothing",
    'if (attribute) return `the schema\'s "${name}" has no attribute "${attribute}"`;',
    "",
  ),
  reasons(
    "reason: an object in a text is nothing",
    'else return "text holds an embedded object";',
    "else continue;",
  ),

  host(
    "host: several updates are several changes",
    "    const update = held.session.batch(() => {\n      held.doc.transact(() => {",
    "    const update = held.session.batch(() => {\n      ((run: () => void, _by: unknown) => run())(() => {",
  ),
  host("host: closing says nothing", "      held.awareness.setLocalState(null);\n", ""),
  host(
    "host: changes from elsewhere go into a page that is read",
    "if (!held.session.editable) throw",
    "if (false) throw",
  ),

  awareness("presence: an old one counts", "clock < known ||", "false ||"),
  awareness("presence: one that left comes back only later", "!(state === null && before)", "true"),
  awareness("presence: said to be gone, it says nothing", "if (before) this.advance(now);", ""),
  awareness("presence: a quiet client says nothing", "now - own.heard >= OUTDATED / 2", "false"),
  awareness(
    "presence: says so too late",
    "now - own.heard >= OUTDATED / 2",
    "now - own.heard > OUTDATED / 2",
  ),
  awareness("presence: others are never forgotten", "now - heard >= OUTDATED", "false"),
  awareness(
    "presence: forgotten a moment too late",
    "now - heard >= OUTDATED",
    "now - heard > OUTDATED",
  ),

  host("host: what came in goes out again", "if (origin !== REMOTE) (session", "(session"),
  host(
    "lock: what is changed meanwhile goes out at once",
    "(session.editable ? updates : withheld)",
    "updates",
  ),
  host(
    "lock: what is changed meanwhile is lost",
    "if (editable) page.updates.push(...page.withheld.splice(0));",
    "",
  ),
  host("lock: none", "!changed && fit.fits;", "!changed;"),
  host(
    "lock: a reader may write once it fits",
    "config.editable !== false && !changed",
    "!changed",
  ),
  host("lock: a gap is not told", "gap: updatesMissing(held.doc),", "gap: false,"),
  host("lock: missing updates are no reason", "reason ?? MISSING", 'reason ?? "unknown"'),
  binding(
    "lock: judged while updates are missing",
    "reason: updatesMissing(this.doc) ? null : reason",
    "reason",
  ),
  binding(
    "lock: deletions that wait are not missing",
    "store.pendingStructs !== null || store.pendingDs !== null",
    "store.pendingStructs !== null",
  ),
  binding(
    "lock: for good",
    'safely("whether the page fits is not known", () => this.settle(selection));',
    "",
  ),
  binding(
    "lock: a verdict stays when its block changes",
    "      this.verdicts.delete(type);\n",
    "",
  ),
  binding(
    "lock: the order of the blocks is not judged",
    "!types.length || match?.validEnd",
    "true || match?.validEnd",
  ),

  binding(
    "line: an emptied container has none",
    "this.fillEmpty = options.onFit\n",
    "this.fillEmpty = (undefined as typeof options.onFit)\n",
  ),
  binding("line: shown while updates are missing", "updatesMissing(doc) ? [] :", "false ? [] :"),
  places(
    "place: in a line only the view has",
    "absolutePositionToRelativePosition",
    "pos > 0 && pos < pNodeSize && n._length === 0",
    "pos === 1 && n._length === 0 && pNodeSize > 1",
  ),
  host(
    "lock: its code is that of what does not fit",
    '"updates-missing" : "does-not-fit"',
    '"does-not-fit" : "does-not-fit"',
  ),
  binding(
    "texts: on the seam goes to the one after",
    "run.from <= from && from <= run.to",
    "run.from <= from && (from < run.to || run.to === end)",
  ),
  own("caret: put into a character", "binding.ts", "    selectingCharacters(tr);\n", ""),
  places(
    "caret: at the end of an empty line",
    "absolutePositionToRelativePosition",
    "Y.createRelativePositionFromTypeIndex(type, 0, -1)",
    "Y.createRelativePositionFromTypeIndex(type, 0, type._length === 0 ? 0 : -1)",
  ),
  reconciliation(
    "texts: two in one line become one",
    "updateYFragment",
    "if (meta.writeSeam?.(yDomFragment, before, pNode)) {",
    "if (false) {",
  ),
  reconciliation(
    "texts: a line put before two joins them",
    "preservePrependedTextblock",
    "meta.writeSeam?.(plan.original, before.parent, before.parent)",
    "false",
  ),
  binding(
    "texts: two that did not change become one",
    "if (before === after || before.content.eq(after.content)) return true;",
    "",
  ),
  own(
    "caret: goes to a line that says the same",
    "positions.ts",
    "if (at === null || !page.resolve(at).parent.isTextblock) return false;",
    "return false;",
  ),
  binding("line: shown bare, it stays so", "if (isWaiting) this.readAgain();", ""),
  binding(
    "line: what a bare one is in is not read again",
    "        type = type.parent;\n",
    "        break;\n",
  ),
  own(
    "caret: at a line's start it stays when the words go",
    "positions.ts",
    "position.item ?? firstLetters.get(position) ?? position.type",
    "position.item ?? position.type",
  ),
  binding(
    "carets: a place below zero is looked up",
    "    } catch {\n      return null;\n    }\n  }\n\n  // The top-level Yjs element",
    "    } catch (error) {\n      throw error;\n    }\n  }\n\n  // The top-level Yjs element",
  ),
  binding(
    "error: unlocked before the page is read",
    "    if (!this.fits && this.misfit(schema) !== null) return this.judge(schema);\n",
    "    if (!this.fits) this.judge(schema);\n    if (!this.fits) return;\n",
  ),
  binding("error: a page that is not shown is not locked", "    if (!isShown) this.lock();\n", ""),
  binding(
    "error: locked without a reason",
    'const reason = updatesMissing(this.doc) ? null : "the page could not be shown";',
    "const reason = null;",
  ),
  binding("error: behind the page, it is not locked", "    if (!isInStep) this.lock();\n", ""),
  own(
    "held: blocks someone writes beside become text",
    "positions.ts",
    "if (!rel?.held) return false;",
    "if (!rel?.held || rel) return false;",
  ),
  held(
    "the next node is selected when all of it is gone",
    "const caret = isInLine ? caretNear(doc, near) : caretWhereHeld(tree, doc, held);",
    "const caret = Selection.near(doc.resolve(Math.min(held.from, doc.content.size)));",
  ),
  binding(
    "held: what is selected moves with a page that is read once more",
    "    if (!restoreHeld(tr, selection, this)) keepToText(tr, selection);\n",
    "",
  ),
  held("an object that stands in is the person's own", "if (before) return before as Held<E>;", ""),
  own(
    "held: a caret becomes the object that is next",
    "positions.ts",
    "  if (!restoreHeld(tr, rel, binding)) restoreEnds(tr, rel, binding, since);\n  keepToText(tr, rel);",
    "  if (!restoreHeld(tr, rel, binding)) restoreEnds(tr, rel, binding, since);",
  ),
  own(
    "held: what an undo brings back is not known",
    "tree.ts",
    "while (item?.redone)",
    "while (false && item?.redone)",
  ),
  held(
    "a moved block is looked for in its old place",
    "if (!letters.length || !letters.every((letter) => tree.isGone(letter))) return place;",
    "return place;",
  ),
  held("blocks are selected forward", "begin!, end!, held.backward)", "begin!, end!, false)"),
  held(
    "cells whose anchor is gone start from the other end",
    "const first = isBackward ? left.at(-1) : left[0];",
    "const first = isBackward ? left[0] : left.at(-1);",
  ),
  held(
    "a block someone adds between is selected",
    "while (own.has(to)) to++;",
    "while (own.has(to) || own.has(to + 1)) to++;",
  ),
  held(
    "a row someone adds inside is selected",
    "if (selection?.ranges.every(({ $from }) => own.has($from.pos - 1))) return selection;",
    "if (selection) return selection;",
  ),
  held(
    "one that said the same all along is the moved one",
    "if (child.eq(node) && !others.has(shown!.at(index)!)) same.push(index);",
    "if (child.eq(node)) same.push(index);",
  ),
  held(
    "an object in a line is not",
    "} else if (selection instanceof NodeSelection) starts = [selection.from];",
    "} else if (selection instanceof NodeSelection && !$from.parent.inlineContent) starts = [selection.from];",
  ),
  held(
    "a caret goes to any line that says the same",
    "if (past ? tree.isNew(element) : tree.isChanged(element))",
    "if (past || true)",
  ),
  held(
    "a caret whose line is gone goes to the start of what it was in",
    "const beside = element === null ? null : placeOf(tree, shownIn, doc, element);",
    "const beside = element === null || holder ? null : placeOf(tree, shownIn, doc, element);",
  ),
  binding(
    "page: of the last two that say the same the other is deleted",
    "const isRemoval = newEnd === start && kept > 0;",
    "const isRemoval = false && kept > 0;",
  ),
  held(
    "the line shown in an empty container is not on the page",
    "const isShown = holder !== null && siblings.children.length === 0;",
    "const isShown = false;",
  ),
  held("the caret goes to the start of what they were in", "if (now >= 0) index = now + 1;", ""),
  own(
    "held: text beside blocks is counted",
    "tree.ts",
    ".filter((child) => child instanceof Y.XmlElement)",
    ".filter((child): child is Y.XmlElement => true)",
  ),
  held(
    "a block nobody knows is counted",
    "tree.children(holder).filter((child) => nodes[tree.name(child)]);\n    const indexes",
    "tree.children(holder).filter(() => nodes);\n    const indexes",
  ),
  held(
    "blocks that are not the page's one by one are held",
    "const shown = isEach\n",
    "const shown = isEach || true\n",
  ),
];

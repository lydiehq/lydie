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
};

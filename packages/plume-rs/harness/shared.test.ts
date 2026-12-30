import { describe, expect, test } from "bun:test";

import * as Yjs from "yjs";

import { keptTextSuite } from "../../plume-yjs/test/kept-text";
import type { Block, SelectionRange } from "../../plume/src/index";
import { anyJson, attributeValue } from "./attributes";
import { listening } from "./caught";
import { sharedPlume } from "./gate-shared";
import { sharedCase } from "./generate-shared";
import { nativePlume, runPair } from "./intents";
import type { PlumeEngine } from "./intents";
import { nativeEngine, requireLibrary } from "./native";
import { encode } from "./peer";
import { mixSeed, Random } from "./random";
import { knownFor, wrongCases } from "./room-cases";
import { DISAGREE, judgeRoom, roomOf } from "./rooms";
import type { Room } from "./rooms";
import type { Json } from "./runner";

console.warn = () => {};

describe("a page in Yjs, in the native engine", async () => {
  const native = nativeEngine(requireLibrary());
  const own = nativePlume(native);
  const reference = await sharedPlume("plume");
  const { Y, hashOfJSON } = reference.plume.shared!;

  const page = (write: (doc: InstanceType<typeof Y.Doc>) => void, client = 9) => {
    const doc = new Y.Doc();
    doc.clientID = client;
    doc.transact(() => write(doc));
    return { doc, state: encode(Y.encodeStateAsUpdate(doc)) };
  };
  const line = (...texts: string[]) => {
    const made = new Y.XmlElement("paragraph");
    made.insert(
      0,
      texts.map((text) => new Y.XmlText(text)),
    );
    return made;
  };

  test("gives marks the names JavaScript gives them", () => {
    const attrs = { id: { default: null }, data: { default: null } };
    const schema = {
      nodes: { doc: { content: "text*" }, text: {} },
      marks: { comment: { attrs, excludes: "" }, é漢: { attrs, excludes: "" }, bold: {} },
    };
    const random = new Random(5);
    const marks = Array.from({ length: 20_000 }, () => {
      const id = attributeValue(random, "id");
      const more = { id, data: random.chance(0.1) ? undefined : anyJson(random, 4) };
      return { type: random.pick(["comment", "é漢"]), attrs: random.chance(0.5) ? more : { id } };
    });
    const answer = native.call("markNames", JSON.stringify({ schema, marks }));
    const { Schema } = reference.plume.model;
    const known = new Schema(schema);
    const names = marks.map((json) => {
      const mark = known.markFromJSON(json);
      return `${mark.type.name}--${hashOfJSON(mark.toJSON())}`;
    });
    expect(new Set(names).size).toBeGreaterThan(2500);
    expect(JSON.parse(answer)).toEqual(names);
    const plain = { schema, marks: [{ type: "bold" }] };
    expect(native.call("markNames", JSON.stringify(plain))).toBe('["bold"]');
  });

  test("answers what is done on shared pages as the JavaScript host does, byte for byte", () => {
    let calls = 0;
    for (let i = 0; i < 700; i++) {
      const seed = mixSeed(2028, i);
      const ran = runPair(reference, own, sharedCase(seed));
      calls += ran.calls;
      expect({ seed, difference: ran.difference }).toEqual({ seed, difference: null });
    }
    expect(calls).toBeGreaterThan(30_000);
  });

  const engines = { plume: reference, native: own };
  const judge = (room: Room) => judgeRoom(engines, room);

  test("ends rooms of the web editor and both engines with one page", () => {
    let together = 0;
    for (let i = 0; i < 250; i++) {
      const seed = mixSeed(2029, i);
      const room = roomOf(seed);
      const verdict = judge(room);
      const { own: ran, fault } = verdict;
      if (ran.end === "bytes" || ran.end === "content") together++;
      if (!fault || (fault !== DISAGREE && knownFor(room, verdict, judge))) continue;
      throw new Error(`Seed ${seed}: ${fault}`);
    }
    // The others are read-only, or an engine threw: README, "Rooms".
    expect(together).toBeGreaterThan(210);
  });

  test("ends the rooms that were kept as they should end", () => {
    expect(wrongCases(judge)).toEqual([]);
  });

  test("does not open under a client id the page has, or without one", () => {
    const { state } = page((doc) => doc.getXmlFragment("default").insert(0, [line("one")]));
    const open = (engine: PlumeEngine, client?: number) =>
      engine.open("standard", { state, client }, { client: client ?? 0 });
    expect(open(own, 9)).toContain("the page has the client 9 already");
    expect(open(own)).toContain("needs `client`");
    expect(open(own, -1)).toContain("needs `client`");
    expect(JSON.parse(open(own, 10))).toMatchObject({ editable: true, reason: null, yjs: [] });
    // Yjs itself says nothing: it goes on under another id.
    const doc = new Y.Doc();
    doc.clientID = 9;
    Y.applyUpdate(doc, new Uint8Array(Buffer.from(state, "base64")));
    expect(doc.clientID).not.toBe(9);
  });

  test("joins two texts side by side no more than JavaScript does", () => {
    // Its author does, and is not let in again: whoever opens the page leaves them.
    const { state } = page((doc) => doc.getXmlFragment("default").insert(0, [line("one", " two")]));
    for (const client of [9, 10]) {
      const check = own.check("standard", { state, client });
      expect(check).toBe(reference.check("standard", { state, client }));
      expect(check).toBe('{"ok":true}');
    }
  });

  test("takes a page that was cut short, or is none, as an error", () => {
    const { state } = page((doc) => doc.getXmlFragment("default").insert(0, [line("one")]));
    const bytes = Buffer.from(state, "base64");
    for (let length = 1; length < bytes.length; length++) {
      const cut = bytes.subarray(0, length).toString("base64");
      const answers = [reference, own].map((engine) =>
        engine.open("standard", { state: cut, client: 5 }, { client: 5 }).startsWith('{"error"'),
      );
      expect({ length, answers }).toEqual({ length, answers: [answers[0]!, answers[0]!] });
    }
    for (const state of ["*", "abc", "====", "AAA"])
      expect(own.open("standard", { state, client: 5 }, { client: 5 })).toContain("not base64");
  });

  // What of the letters is to be there does not depend on what the engines agree on.
  describe.each([reference, own])("blocks changed while someone types in others", (engine) => {
    const schema = reference.schema("lydie", true);
    keptTextSuite((doc) => {
      const state = encode(Yjs.encodeStateAsUpdate(doc));
      const opened = engine.open("lydie", { state, client: 5, mac: true }, { client: 5 });
      const { id } = JSON.parse(opened) as { id: number };
      const ask = (method: string, ...args: Json[]) => {
        const answer = engine.call(method, id, ...args);
        if (answer.startsWith('{"error"')) throw new Error(answer);
        const { yjs = [] } = JSON.parse(answer) as { yjs?: string[] };
        for (const update of yjs)
          Yjs.applyUpdate(doc, new Uint8Array(Buffer.from(update, "base64")), engine);
        return answer;
      };
      const receive = (update: Uint8Array, origin: unknown) => {
        if (origin !== engine) ask("applyUpdate", encode(update));
      };
      doc.on("update", receive);
      // As the app's copy (packages/sync/src/collab/collab.ts): what it forgets the engine is not told.
      doc.gcFilter = ({ content, parent }) =>
        !(content instanceof Yjs.ContentType) && !(parent as Yjs.XmlText)._item?.deleted;
      const now = () => schema.nodeFromJSON(JSON.parse(engine.call("document", id)));
      const shown = () =>
        JSON.parse(ask("snapshot")) as { blocks: Block[]; selection: SelectionRange };
      const select = (anchor: number, head: number, blocks = false) => {
        const all = shown().blocks;
        const lines: number[] = [];
        now().descendants((node, pos) => void (node.isTextblock && lines.push(pos + 1)));
        expect(lines).toHaveLength(all.length);
        const [from, to] = [anchor, head].map((pos) => {
          const index = lines.filter((start) => start <= pos).length - 1;
          return { block: all[index]!.key, offset: pos - lines[index]! };
        });
        ask("dispatch", { type: "select", anchor: from!, head: to!, ...(blocks && { blocks }) });
      };
      return {
        state: () => ({ doc: now() }) as never,
        select,
        press: (key) => void ask("dispatch", { type: "key", key }),
        type(text) {
          const { anchor, head } = shown().selection;
          ask("dispatch", { type: "edit", from: anchor, to: head, text, applied: false } as never);
        },
        paste: (text) => void ask("dispatch", { type: "paste", text }),
        destroy() {
          doc.off("update", receive);
          engine.close(id);
        },
      };
    }, 20);
  });

  // As packages/plume-yjs/src/selected-blocks.test.ts says it should be, whatever the engines agree on.
  describe.each([reference, own])("selected blocks", (engine) => {
    type Shown = { blocks: Block[]; selection: SelectionRange | null };
    const element = (name: string, ...children: Yjs.XmlElement[]) => {
      const made = new Y.XmlElement(name);
      made.insert(0, children);
      return made;
    };
    const open = (...blocks: Yjs.XmlElement[]) => openAs("standard", ...blocks);
    const openAs = (definition: string, ...blocks: Yjs.XmlElement[]) => {
      const { doc, state } = page((doc) => doc.getXmlFragment("default").insert(0, blocks));
      const config = { state, client: 5, mac: true };
      const { id } = JSON.parse(engine.open(definition, config, { client: 5 })) as { id: number };
      const ask = (method: string, ...args: Json[]) => {
        const answer = engine.call(method, id, ...args);
        expect(answer).not.toContain('"error"');
        for (const update of (JSON.parse(answer) as { yjs?: string[] }).yjs ?? [])
          Y.applyUpdate(doc, new Uint8Array(Buffer.from(update, "base64")), "own");
        return JSON.parse(answer) as Shown;
      };
      let kept: string[] | null = null;
      doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === "own") return;
        if (kept) kept.push(encode(update));
        else ask("applyUpdate", encode(update));
      });
      // What they write from here on comes when it is told to.
      const late = () => {
        const updates: string[] = (kept = []);
        return (index: number) => {
          kept = null;
          ask("applyUpdate", updates[index]!);
        };
      };
      const shown = () => ask("snapshot");
      const texts = () => shown().blocks.map(({ text }) => text);
      const point = (text: string) => ({
        block: shown().blocks.find((block) => block.text === text)!.key,
        offset: 0,
      });
      return {
        doc,
        page: doc.getXmlFragment("default"),
        texts,
        late,
        caret: (text: string) =>
          ask("dispatch", { type: "select", anchor: point(text), head: point(text) }),
        cells: (anchor: string, head: string) =>
          ask("dispatch", { type: "select", anchor: point(anchor), head: point(head) }),
        // By the number of a line.
        putCaret(index: number, offset: number) {
          const at = { block: shown().blocks[index]!.key, offset };
          ask("dispatch", { type: "select", anchor: at, head: at });
        },
        selectLine(index: number) {
          const at = { block: shown().blocks[index]!.key, offset: 0 };
          ask("dispatch", { type: "select", anchor: at, head: at, blocks: true });
        },
        caretNow() {
          const { blocks, selection } = shown();
          const { anchor, head } = selection!;
          const index = blocks.findIndex(({ key }) => key === head.block);
          const isCaret = anchor.block === head.block && anchor.offset === head.offset;
          return `${isCaret ? "" : "not a caret: "}${blocks[index]!.text}|${head.offset}, ${index}`;
        },
        isDividerSelected() {
          const { blocks, selection } = shown();
          const { anchor, head } = selection!;
          const isRange = selection!.blocks || anchor.offset !== head.offset;
          const ends = [anchor, head].map(({ block }) => blocks.find(({ key }) => key === block)!);
          return isRange && ends.some(({ type }) => type === "horizontalRule");
        },
        select: (anchor: string, head: string) =>
          ask("dispatch", {
            type: "select",
            anchor: point(anchor),
            head: point(head),
            blocks: true,
          }),
        key: (key: string) => ask("dispatch", { type: "key", key }),
        decorate: (group: string, specs: Json[]) => ask("decorate", group, specs),
        drawn: () =>
          shown()
            .blocks.flatMap(({ text, decorations }) =>
              (decorations ?? []).map(({ group, from, to }) => `${group} ${text}|${from}-${to}`),
            )
            .sort(),
        selected() {
          const { blocks, selection } = shown();
          const text = (key: string) => blocks.find((block) => block.key === key)!.text;
          const { anchor, head } = selection!;
          const kind = selection!.blocks ? "blocks" : selection!.cells ? "cells" : "text";
          return [kind, text(anchor.block), text(head.block)];
        },
        close: () => engine.close(id),
      };
    };

    test("stay the ones that are, beside what is not shown", () => {
      const said: string[] = [];
      const stop = listening(({ line }) => said.push(line));
      const strays = {
        "loose text": () => new Y.XmlText("loose"),
        "an unknown block": () => element("kanban", line("card")),
      };
      const wrong: object[] = [];
      let shown = 0;
      for (const [name, stray] of Object.entries(strays))
        for (const inList of [false, true])
          for (const [anchor, head] of [
            ["A", "A"],
            ["B", "C"],
            ["C", "C"],
          ] as const) {
            const lines = ["A", "B", "C"].map((text) => line(text));
            const items = () =>
              element("bulletList", ...lines.map((own) => element("listItem", own)));
            const at = open(...(inList ? [items()] : lines), line("end"));
            const { page } = at;
            const write = (text: string) =>
              ((page.get(page.length - 1) as Yjs.XmlElement).get(0) as Yjs.XmlText).insert(0, text);
            at.select(anchor, head);
            const holder = inList ? (page.get(0) as Yjs.XmlElement) : page;
            const before = ["blocks", anchor, head];
            const look = (when: string) => {
              const now = at.selected();
              if (!Bun.deepEquals(now, before)) wrong.push({ name, inList, before, when, now });
            };
            holder.insert(1, [stray()]);
            write("1");
            // Where the list is not shown there is nothing to select.
            const isShown = at.texts().includes("A");
            if (isShown) look("beside it");
            holder.delete(1, 1);
            write("2");
            expect(at.texts()).toContain("21end");
            if (isShown) {
              shown++;
              look("once it is gone");
              at.key("Backspace");
              const left = at.texts().filter((text) => /^[ABC]$/.test(text));
              const wanted = ["A", "B", "C"].filter((text) => text < anchor || text > head);
              if (!Bun.deepEquals(left, wanted)) wrong.push({ name, inList, before, left, wanted });
            }
            at.close();
          }
      stop();
      expect(wrong).toEqual([]);
      expect(said).toEqual([]);
      expect(shown).toBeGreaterThan(5);
    });

    test("come back with an undo, also after a redo", () => {
      const at = open(...["A", "B", "C", "D"].map((text) => line(text)));
      at.select("B", "C");
      at.key("Backspace");
      for (let again = 0; again < 3; again++) {
        at.key("Mod-z");
        expect(at.texts()).toEqual(["A", "B", "C", "D"]);
        expect(at.selected()).toEqual(["blocks", "B", "C"]);
        at.key("Mod-Shift-z");
        expect(at.texts()).not.toContain("B");
      }
      at.close();
    });

    const textIn = (holder: Yjs.XmlFragment, ...path: number[]) =>
      path.reduce((at, index) => at.get(index) as never, holder) as unknown as Yjs.XmlText;
    test.each([
      [
        "a line that was missing is shown",
        () => [
          element("bulletList", element("listItem", line("A"))),
          element("horizontalRule"),
          line("end"),
        ],
        [
          (page: Yjs.XmlFragment) => textIn(page, 2, 0).insert(0, "x"),
          (page: Yjs.XmlFragment) => textIn(page, 2, 0).delete(0, 1),
          (page: Yjs.XmlFragment) => (textIn(page, 0, 0) as unknown as Yjs.XmlElement).delete(0, 1),
        ],
        [1, 2, 0],
      ],
      [
        "a page had no line for a while",
        () => [element("bulletList", element("listItem", line("A"))), element("horizontalRule")],
        [
          (page: Yjs.XmlFragment) => page.insert(2, [element("horizontalRule")]),
          (page: Yjs.XmlFragment) => {
            page.delete(0, 1);
            page.insert(0, [line("B")]);
          },
        ],
        [1, 0],
      ],
    ] as const)("become no other block when %s", (_name, blocks, edits, order) => {
      for (const isCaret of [false, true]) {
        const at = open(...blocks());
        if (isCaret) at.caret("A");
        else at.select("A", "A");
        const deliver = at.late();
        for (const edit of edits) at.doc.transact(() => edit(at.page));
        for (const index of order) deliver(index);
        expect({ isCaret, isDivider: at.isDividerSelected() }).toEqual({
          isCaret,
          isDivider: false,
        });
        at.close();
      }
    });

    test("stay so when a missing update comes, one that someone put there too", () => {
      const at = open(line("A"), element("horizontalRule"), line("end"));
      const third = new Y.Doc();
      third.clientID = 11;
      Y.applyUpdate(third, Y.encodeStateAsUpdate(at.doc));
      third.on("update", (update: Uint8Array) => Y.applyUpdate(at.doc, update));
      const deliver = at.late();
      textIn(at.page, 2, 0).insert(0, "x");
      textIn(at.page, 2, 0).delete(0, 1);
      third.transact(() => {
        const theirs = third.getXmlFragment("default");
        theirs.delete(0, 1);
        theirs.insert(0, [element("bulletList", element("listItem", line("")))]);
      });
      deliver(1);
      deliver(2);
      at.select("", "");
      expect(at.selected()).toEqual(["blocks", "", ""]);
      deliver(0);
      expect(at.selected()).toEqual(["blocks", "", ""]);
      expect(at.isDividerSelected()).toBe(false);
      at.close();
    });

    test("are a caret after an undo when they are gone", () => {
      for (const which of ["A", "B"]) {
        const at = open(
          element("blockquote", line("A"), line("B")),
          element("horizontalRule"),
          line("end"),
        );
        at.select(which, which);
        at.key("Backspace");
        at.caret("end");
        at.page.delete(0, 1);
        at.key("Mod-z");
        expect({ which, isDivider: at.isDividerSelected() }).toEqual({ which, isDivider: false });
        at.close();
      }
    });

    const items = (...texts: string[]) =>
      element("bulletList", ...texts.map((text) => element("listItem", line(text))));
    const lines = (...texts: string[]) => texts.map((text) => line(text));
    const swapped = (page: Yjs.XmlFragment, from: number, to: number, own: Yjs.XmlElement) => {
      page.delete(from, 1);
      page.insert(to, [own]);
    };

    test("stay, and one that someone adds between them is not selected, nor what is past it", () => {
      for (const [anchor, head, kept, left] of [
        ["B", "D", ["B", "C"], ["A", "new", "D", "E"]],
        ["D", "B", ["D", "D"], ["A", "B", "C", "new", "E"]],
      ] as const) {
        const at = open(...lines("A", "B", "C", "D", "E"));
        at.select(anchor, head);
        at.page.insert(3, [line("new")]);
        expect(at.selected()).toEqual(["blocks", ...kept]);
        at.key("Backspace");
        expect(at.texts().filter(Boolean)).toEqual([...left]);
        at.close();
      }
    });

    test("in a table stay, and a row or a column someone adds is not selected", () => {
      const cell = (text: string) => element("tableCell", line(text));
      const row = (texts: string) => element("tableRow", ...[...texts].map(cell));
      const addRow = (table: Yjs.XmlElement) => table.insert(1, [row("xyz")]);
      const addColumn = (table: Yjs.XmlElement) =>
        [..."xyz"].forEach((text, index) =>
          (table.get(index) as Yjs.XmlElement).insert(1, [cell(text)]),
        );
      for (const [add, anchor, head, now, left] of [
        [addRow, "a", "h", ["a", "b"], "cxyzdefghi"],
        [addRow, "h", "a", ["h", "d"], "abcxyzfi"],
        [addRow, "b", "g", ["b", "a"], "cxyzdefghi"],
        [addColumn, "a", "h", ["a", "g"], "xbcyefzhi"],
        [addColumn, "h", "a", ["h", "b"], "axcdyfgzi"],
      ] as const) {
        const table = element("table", ...["abc", "def", "ghi"].map(row));
        const at = openAs("hosted", table, line("end"));
        at.cells(anchor, head);
        at.doc.transact(() => add(at.page.get(0) as Yjs.XmlElement));
        const what = `${add.name}, ${anchor} to ${head}`;
        expect({ what, now: at.selected() }).toEqual({ what, now: ["cells", ...now] });
        at.key("Backspace");
        expect({ what, left: at.texts().join("") }).toEqual({ what, left: `${left}end` });
        at.close();
      }
    });

    test("that say the same are told apart: what goes is what was selected", () => {
      const wordsOf = (holder: Yjs.XmlFragment): string => {
        const child = holder.get(0) as unknown;
        return child instanceof Y.XmlText ? child.toString() : wordsOf(child as Yjs.XmlFragment);
      };
      const wrong: object[] = [];
      for (const kind of ["lines", "quotes", "items"])
        for (const count of [2, 3])
          for (let index = 0; index < count; index++) {
            const same = Array.from({ length: count }, () => "same");
            const blocks =
              kind === "lines"
                ? lines(...same)
                : kind === "quotes"
                  ? same.map((text) => element("blockquote", line(text)))
                  : [items(...same)];
            const at = open(...blocks, line("end"));
            const holder = kind === "items" ? (at.page.get(0) as Yjs.XmlElement) : at.page;
            const all = Array.from(
              { length: count },
              (_, own) => holder.get(own) as Yjs.XmlElement,
            );
            at.selectLine(index);
            at.key("Backspace");
            for (const [own, each] of all.entries())
              if (
                each._item!.deleted !== (own === index) ||
                (own !== index && wordsOf(each) !== "same")
              )
                wrong.push({ kind, count, index, own });
            at.close();
          }
      expect(wrong).toEqual([]);
    });

    test("are no matter for a caret, which stays where its line was, or goes with its words", () => {
      const cases: [
        string,
        () => Yjs.XmlElement[],
        number,
        (page: Yjs.XmlFragment) => void,
        string,
      ][] = [
        [
          "another says the same",
          () => lines("same", "X", "same", "end"),
          0,
          (page) => page.delete(0, 1),
          "X|0, 0",
        ],
        [
          "the one before does",
          () => lines("same", "X", "same", "end"),
          2,
          (page) => page.delete(2, 1),
          "end|0, 2",
        ],
        ["the last", () => lines("X", "same"), 1, (page) => page.delete(1, 1), "X|1, 0"],
        [
          "in a list",
          () => [items("same", "X", "same"), line("same")],
          1,
          (page) => (page.get(0) as Yjs.XmlElement).delete(1, 1),
          "same|0, 1",
        ],
        [
          "with all it was in",
          () => [line("X"), items("same"), line("Y"), items("same")],
          1,
          (page) => page.delete(1, 1),
          "Y|0, 1",
        ],
        [
          "moved",
          () => lines("same", "X", "same", "Y"),
          0,
          (page) => swapped(page, 0, 3, line("same")),
          "same|2, 3",
        ],
        [
          "made a heading and typed in",
          () => lines("X", "same", "same"),
          1,
          (page) => {
            const heading = new Y.XmlElement("heading");
            heading.insert(0, [new Y.XmlText("same!")]);
            swapped(page, 1, 1, heading);
          },
          "same!|2, 1",
        ],
        [
          "joined to the line before",
          () => lines("X", "same", "same"),
          1,
          (page) => {
            page.delete(1, 1);
            textIn(page, 0, 0).insert(1, "same");
          },
          "Xsame|3, 0",
        ],
      ];
      const now = cases.map(([name, blocks, index, change]) => {
        const at = open(...blocks());
        at.putCaret(index, 2);
        at.doc.transact(() => change(at.page));
        const caret = at.caretNow();
        at.close();
        return [name, caret];
      });
      expect(now).toEqual(cases.map(([name, , , , wanted]) => [name, wanted]));
    });

    // Lines that change places are written by the words that differ, each in the line that was there.
    test("are no matter for a caret whose line changes places with another, whatever they have in common", () => {
      const cases: Record<string, string[]> = {
        "the same end": ["First item", "Second item"],
        "the same start": ["Item one", "Item two"],
        "all but one word the same": ["Buy red apples today", "Buy green apples today"],
        "one is the end of the other": ["one two", "two"],
        "one is the start of the other": ["one", "one two"],
        "three, turned round": ["First item", "Second item", "Third item"],
        "three, the last one first": ["Buy red apples", "Buy ripe apples", "Buy apples"],
      };
      const say = (text: Yjs.XmlText, words: string) => {
        const old = text.toString();
        let start = 0;
        while (start < Math.min(old.length, words.length) && old[start] === words[start]) start++;
        let end = 0;
        const most = Math.min(old.length, words.length) - start;
        while (end < most && old.at(-1 - end) === words.at(-1 - end)) end++;
        text.delete(start, old.length - start - end);
        text.insert(start, words.slice(start, words.length - end));
      };
      const lost: string[] = [];
      for (const [name, words] of Object.entries(cases))
        for (const inList of [false, true])
          for (const by of name.startsWith("three") ? [1, 2] : [1])
            for (const [index, own] of words.entries())
              for (let offset = 0; offset <= own.length; offset++) {
                const at = open(
                  line("top"),
                  ...(inList ? [items(...words)] : lines(...words)),
                  line("end"),
                );
                at.putCaret(1 + index, offset);
                at.doc.transact(() =>
                  words.forEach((_, place) => {
                    const path = inList ? [1, place, 0, 0] : [1 + place, 0];
                    say(textIn(at.page, ...path), words[(place + by) % words.length]!);
                  }),
                );
                const want = `${own}|${offset}, ${1 + ((index - by + words.length) % words.length)}`;
                const now = at.caretNow();
                if (now !== want) lost.push(`${name}, ${inList}: ${now}, not ${want}`);
                at.close();
              }
      expect(lost).toEqual([]);
    });

    test("leave what is drawn on the lines it was on, after an undo and a redo", () => {
      const words = ["one", "two", "three", "four"];
      for (const caretIn of words)
        for (const keyed of ["Enter", "Backspace", "Tab"]) {
          // What lies in the very line that goes into another is moved by that; a person's caret is set again.
          if (keyed === "Tab" && caretIn === "two") continue;
          const at = open(items(...words), line("end"));
          // Each item starts one and its line another further, after the list's own start.
          const start = (word: string) =>
            words.slice(0, words.indexOf(word)).reduce((sum, { length }) => sum + length + 4, 3);
          const comment = (word: string) => ({
            id: word,
            type: "comment",
            from: start(word),
            to: start(word) + word.length,
          });
          const caret = start(caretIn) + 2;
          at.decorate("comments", [comment("one"), comment("four")]);
          at.decorate("carets", [{ id: "ana", type: "caret", from: caret, to: caret }]);
          const before = at.drawn();
          expect(before).toEqual(
            ["carets " + caretIn + "|2-2", "comments four|0-4", "comments one|0-3"].sort(),
          );
          at.putCaret(1, 3);
          at.key(keyed);
          for (const key of ["Mod-z", "Mod-Shift-z", "Mod-z"]) at.key(key);
          expect({ caretIn, keyed, drawn: at.drawn() }).toEqual({ caretIn, keyed, drawn: before });
          at.close();
        }
    });
  });
});

import UIKit

// Drives the real text view the way the keyboard does and writes what happened to
// Documents/selftest.json. Started with the launch argument -selftest: the standard schema
// first, then Lydie's sample page on Lydie's engine.
final class SelfTest {
    private let controller: EditorViewController
    private var editor: PlumeEditor
    private var steps: [[String: Any]] = []
    private var timings: [String: Any] = [:]
    private var counts: [String: Int] = ["edits": 0, "quietEdits": 0, "resyncs": 0]

    init(controller: EditorViewController) {
        self.controller = controller
        editor = controller.editor
    }

    private func check(_ name: String, _ passed: Bool, _ detail: String = "") {
        let mismatch = editor.mismatch()
        steps.append([
            "name": name, "ok": passed && mismatch == nil, "detail": detail, "mismatch": mismatch ?? NSNull(),
        ])
    }

    private func texts() -> [String] { editor.blocks.map(\.text) }

    // An overlay ("m" + container key, ...) of a block, with the block on screen: overlays are
    // drawn only near the screen.
    private func overlay(_ id: String, at index: Int) -> UIView? {
        reveal(index)
        return editor.overlays[id]
    }

    // A block on screen. TextKit's estimates move as it lays out what it scrolls to: a few rounds.
    private func reveal(_ index: Int) {
        let view = editor.textView
        for _ in 0..<4 {
            view.scrollRangeToVisible(NSRange(location: editor.start(index), length: max(1, editor.blocks[index].length)))
            view.layoutIfNeeded()
        }
    }
    private func containers(_ index: Int) -> [String] { editor.blocks[index].containers.map(\.type) }

    func run() {
        // Sheets open and close at once, so each step finds the one it opened.
        UIView.setAnimationsEnabled(false)
        editor.textView.becomeFirstResponder()
        if ProcessInfo.processInfo.arguments.contains("-long") {
            timings = long()
            return finish()
        }
        withoutDocument()
        behaviour()
        deletionKeepsMarks()
        formatBar()
        tally()
        editor = controller.install(lydie: true)
        editor.textView.becomeFirstResponder()
        lydie { [self] in
            tally()
            refusedCellSteps()
            firstBlockSteps()
            leftCompositionSteps()
            foldSteps()
            lineSteps()
            openingSteps()
            imageSteps { [self] in
                sharedSteps()
                tally()
                finish()
            }
        }
    }

    // Between a view's first frame and its page's arrival a person may tap and type.
    private func withoutDocument() {
        let page = editor
        let script = try! String(contentsOf: Bundle.main.url(forResource: "lydie", withExtension: "js")!, encoding: .utf8)
        editor = PlumeEditor(engine: Engine(script: script))
        let view = editor.textView
        view.frame = CGRect(x: 0, y: 0, width: 300, height: 400)
        controller.view.addSubview(view)
        view.layoutIfNeeded()
        let shut = !view.isEditable && !view.becomeFirstResponder() && !editor.isEditing
        editor.press("a\nb ")
        editor.backspace()
        editor.deleteForward()
        for key in ["Enter", "Tab", "ArrowDown", "Delete", "Meta-b", "Meta-z"] { editor.hardwareKey(key) }
        editor.command("bold")
        editor.paste("pasted")
        editor.copy(cut: true)
        editor.caret(block: 0, offset: 0)
        editor.caretAtEnd(of: 0)
        editor.selectBlocks(0, 1)
        editor.syncSelection()
        editor.toggle(container: "none")
        editor.enterCell("none")
        editor.setFocused(true)
        editor.restyleAll()
        _ = view.accessibilityCustomActions
        check("keys pressed with no page open do nothing", shut && editor.edits == 0 && editor.blocks.isEmpty && view.text.isEmpty,
            "shut \(shut) edits \(editor.edits) text \(view.text ?? "")")
        // What asks no delegate and no `isEditable`: an input method, dictation.
        view.setMarkedText("に", selectedRange: NSRange(location: 1, length: 0))
        view.unmarkText()
        view.insertText("stray")
        editor.flush()
        settle()
        editor.load(doc: ["type": "doc", "content": [["type": "paragraph"]]])
        let focused = view.becomeFirstResponder()
        editor.press("Hello")
        check("the page then opens without them, and typing works", focused && view.isEditable && texts() == ["Hello"], "focused \(focused) \(texts())")
        view.removeFromSuperview()

        // Return in a page's title, before the page has come: the title lets go of the keyboard.
        func opens(_ before: (PlumeEditor) -> Void) -> Bool {
            editor = PlumeEditor(engine: Engine(script: script))
            controller.view.addSubview(editor.textView)
            editor.focus()
            before(editor)
            editor.load(doc: ["type": "doc", "content": [["type": "paragraph"]]])
            defer { editor.textView.removeFromSuperview() }
            return editor.textView.isFirstResponder
        }
        page.textView.resignFirstResponder()
        let given = opens { _ in }
        let taken = opens { _ in page.textView.becomeFirstResponder() }
        page.textView.resignFirstResponder()
        let blurred = opens { $0.blur() }
        check("the keyboard asked for before a page is there comes with it, unless it went elsewhere", given && !taken && !blurred,
            "given \(given) taken \(taken) blurred \(blurred)")
        editor = page
        editor.textView.becomeFirstResponder()
    }

    // The sheet of a cell with an image and a list, which text would replace.
    private func refusedCellSteps() {
        editor = controller.install(lydie: true, doc: ["type": "doc", "content": [["type": "paragraph"]]], bundle: "hosted-object")
        let item: [String: Any] = ["type": "listItem", "content": [["type": "paragraph", "content": [["type": "text", "text": "Item"]]]]]
        let contents: [(String, [String: Any])] = [
            ("an image", ["type": "image", "attrs": ["src": "none", "alt": "none"]]),
            ("a list", ["type": "bulletList", "content": [item]]),
        ]
        for (name, content) in contents {
            let row: [String: Any] = ["type": "tableRow", "content": [["type": "tableCell", "content": [content]]]]
            editor.load(doc: ["type": "doc", "content": [["type": "table", "content": [row]], ["type": "paragraph"]]])
            let view = editor.textView
            reveal(0)
            let before = editor.engine.document()
            let table = view.descendants(TableView.self).first
            let opened = table.map { editor.openCell(at: $0.convert(CGPoint(x: $0.bounds.midX, y: $0.bounds.midY), to: view)) } ?? false
            settle()
            let sheet = editor.presentedSheet
            sheet?.text.text = "typed"
            sheet?.done()
            settle()
            var presented: UIViewController? = view.window?.rootViewController
            while let next = presented?.presentedViewController { presented = next }
            let alert = presented as? UIAlertController
            let stays = (alert?.presentingViewController != nil) && sheet?.text.window != nil && sheet?.text.text == "typed"
            check("the sheet of a cell with \(name) says why its text is not taken, and stays",
                opened && alert?.message?.contains("an image or a list") == true && stays && before != nil && editor.engine.document() == before,
                "opened \(opened) says \(alert?.message ?? "nothing") stays \(stays)")
            view.window?.rootViewController?.dismiss(animated: false)
            settle()
        }
    }

    // A page that starts with a table or a callout has it under its top edge, in view and in reach.
    private func firstBlockSteps() {
        let paragraph: [String: Any] = ["type": "paragraph", "content": [["type": "text", "text": "words"]]]
        let first: [(String, String, [String: Any])] = [
            ("table", "g", ["type": "table", "content": [["type": "tableRow", "content": (0..<2).map { _ in ["type": "tableCell", "content": [paragraph]] }]]]),
            ("callout", "f", ["type": "callout", "attrs": ["kind": "note", "title": "Titled"], "content": [paragraph]]),
        ]
        for (name, prefix, block) in first {
            editor = controller.install(lydie: true, doc: ["type": "doc", "content": [block, paragraph]])
            let view = editor.textView
            view.becomeFirstResponder()
            for _ in 0..<3 { view.layoutIfNeeded() }
            guard let drawn = editor.overlays.first(where: { $0.key.hasPrefix(prefix) })?.value else {
                if editor.blocks.first?.gridCell != nil || name == "callout" { check("a page starts with a \(name)", false, "\(editor.overlays.keys)") }
                continue
            }
            let top = drawn.frame.minY
            check("a page that starts with a \(name) shows all of it", top >= editor.topInset && top <= editor.topInset + 12,
                "top \(top) inset \(editor.topInset) height \(drawn.frame.height)")
        }
    }

    // A tap on another cell in the middle of a composition: what is marked stays where it is.
    private func leftCompositionSteps() {
        editor = controller.install(lydie: true, doc: ["type": "doc", "content": [
            ["type": "table", "content": [["type": "tableRow", "content": (0..<3).map { _ in ["type": "tableCell", "content": [["type": "paragraph"]]] }]]],
            ["type": "paragraph"],
        ]])
        editor.textView.becomeFirstResponder()
        editor.textView.layoutIfNeeded()
        guard editor.enterCell(editor.blocks[0].key) else { return }
        editor.activeCellView()?.setMarkedText("にほ", selectedRange: NSRange(location: 2, length: 0))
        editor.enterCell(editor.blocks[1].key)
        editor.pressInCell("b")
        editor.activeCellView()?.setMarkedText("か", selectedRange: NSRange(location: 1, length: 0))
        editor.enterCell(editor.blocks[2].key)
        editor.pressInCell("c")
        check("leaving a cell in the middle of a composition leaves its text there", texts() == ["にほ", "bか", "c", ""] && !editor.isComposing,
            "\(texts()) composing \(editor.isComposing) \(editor.mismatch() ?? "")")
    }

    // Folds, the placeholder on the caret's line and a find, as they are drawn.
    private func foldSteps() {
        func callout(_ kind: String, _ title: Any, _ words: String) -> [String: Any] {
            ["type": "callout", "attrs": ["kind": kind, "title": title, "fold": "-"], "content": [
                ["type": "paragraph", "content": [["type": "text", "text": words]]],
                ["type": "paragraph", "content": [["type": "text", "text": "needle under it"]]],
            ]]
        }
        editor = controller.install(lydie: true, doc: ["type": "doc", "content": [
            callout("note", "Titled", "First inside"), callout("toggle", NSNull(), "Second inside"),
            ["type": "paragraph", "content": [["type": "text", "text": "needle outside"]]], ["type": "paragraph"],
        ]], placeholder: "Write here")
        let view = editor.textView
        view.becomeFirstResponder()
        view.layoutIfNeeded()
        func markers() -> [UIButton] { editor.overlays.filter { $0.key.hasPrefix("z") }.compactMap { $0.value as? UIButton }.sorted { $0.frame.minY < $1.frame.minY } }
        let closed = markers().map { $0.accessibilityValue ?? "" }
        let hidden = !texts().contains("First inside")
        markers().first?.sendActions(for: .primaryActionTriggered)
        view.layoutIfNeeded()
        let opened = texts().contains("First inside")
        editor.command("undo")
        view.layoutIfNeeded()
        check("a closed fold has a marker, whose tap shows what is in it", closed == ["collapsed", "collapsed"] && hidden && opened && !texts().contains("First inside"),
            "\(closed) \(texts()) \(editor.blocks.map(\.type))")

        editor.find(["query": "needle"])
        view.layoutIfNeeded()
        let found = editor.findStatus?.count
        let index = editor.blocks.firstIndex { $0.text.hasPrefix("needle") } ?? 0
        let current = editor.attribute(.backgroundColor, block: index) as? UIColor
        let other = editor.blocks.lastIndex { $0.text.hasPrefix("needle") }.map { editor.attribute(.backgroundColor, block: $0) as? UIColor } ?? nil
        let shown = markers().first?.accessibilityValue
        editor.find(["close": true])
        view.layoutIfNeeded()
        check("a find opens the fold a match is in, with the match it is at in a colour of its own",
            found == 3 && shown == "expanded" && current != nil && other != nil && current != other && markers().first?.accessibilityValue == "collapsed",
            "found \(found ?? -1) \(shown ?? "none") then \(markers().first?.accessibilityValue ?? "none")")

        editor.caret(block: editor.blocks.count - 1, offset: 0)
        view.layoutIfNeeded()
        let label = editor.overlays["p"] as? UILabel
        let line = editor.textView.caretRect(for: view.endOfDocument)
        let placed = label.map { abs($0.frame.midY - line.midY) < 2 && $0.text == "Write here" } ?? false
        editor.press("x")
        view.layoutIfNeeded()
        check("the empty line being typed in has the placeholder until there is text", placed && editor.overlays["p"] == nil,
            "label \(label?.frame ?? .zero) caret \(line)")
    }

    // Lines are apart as Styles says, and what is beside and behind them is as high as the text.
    private func lineSteps() {
        let paragraph = { (text: String) -> [String: Any] in ["type": "paragraph", "content": [["type": "text", "text": text]]] }
        let long = String(repeating: "Great way to explore the sights and かな漢字 🏡 ", count: 6)
        editor = controller.install(lydie: true, doc: ["type": "doc", "content": [
            paragraph(long), ["type": "bulletList", "content": [["type": "listItem", "content": [paragraph(long)]]]], paragraph("last"),
        ]])
        let view = editor.textView
        view.layoutIfNeeded()
        let caret = { (offset: Int) -> CGRect in view.caretRect(for: view.position(from: view.beginningOfDocument, offset: offset)!) }
        func tops(_ block: Int) -> [CGFloat] {
            var tops: [CGFloat] = []
            for offset in 0..<editor.blocks[block].text.utf16.count {
                let y = caret(editor.start(block) + offset).midY
                if tops.last.map({ abs($0 - y) > 4 }) ?? true { tops.append(y) }
            }
            return tops
        }
        let wanted = (editor.styles.body.pointSize * LineHeight.text).rounded()
        for (block, name) in [(0, "a paragraph's"), (1, "a list item's")] {
            let lines = tops(block)
            let apart = zip(lines, lines.dropFirst()).map { $1 - $0 }
            check("\(name) lines are all \(Int(wanted)) pt apart, in any script", apart.count > 2 && apart.allSatisfy { abs($0 - wanted) < 0.6 }, "\(apart)")
        }
        let first = caret(0)
        check("the caret is as high as the text, on each line", abs(first.height - editor.styles.body.lineHeight) < 2 && abs(caret(60).height - first.height) < 1, "\(first) \(caret(60))")
        let bullet = editor.overlays.first { $0.key.hasPrefix("m") }?.value
        check("a bullet is beside its first line", bullet.map { abs($0.frame.midY - caret(editor.start(1)).midY) < 1.5 } ?? false, "\(bullet?.frame ?? .null) \(caret(editor.start(1)))")
        let all = view.textRange(from: view.beginningOfDocument, to: view.position(from: view.beginningOfDocument, offset: 120)!)!
        let rects = view.selectionRects(for: all).map(\.rect).filter { $0.width > 1 }.sorted { $0.minY < $1.minY }
        check("a selection has no gaps between its lines", rects.count > 1 && zip(rects, rects.dropFirst()).allSatisfy { $1.minY - $0.maxY < 1 }, "\(rects)")
    }

    // A long page shows its first blocks and gets the rest in turns; a key before that has all of it.
    private func openingSteps() {
        let doc = Sample.long(blocks: 1_000)
        func open() -> Int {
            editor = controller.install(lydie: true, doc: ["type": "doc", "content": [["type": "paragraph"]]])
            editor.opensInSteps = true
            var changed = 0
            editor.onDocumentChange = { changed += 1 }
            editor.load(doc: doc)
            openedChanges = { changed }
            return editor.blocks.count
        }
        let first = open()
        editor.textView.becomeFirstResponder()
        editor.caret(block: 1, offset: 0)
        editor.press("Z")
        let typed = editor.isWhole && editor.blocks[1].text.hasPrefix("Z") && editor.blocks.count > 1_000
        check("a key on a page still opening is taken, and brings the rest", first >= 60 && first < 200 && typed, "first \(first) now \(editor.blocks.count)")
        _ = open()
        var turns = 0
        while !editor.isWhole && turns < 50 { RunLoop.main.run(until: Date().addingTimeInterval(0.01)); turns += 1 }
        editor.textView.layoutIfNeeded()
        check("a long page comes in turns, and is no edit", editor.isWhole && openedChanges() == 0 && editor.blocks.count > 1_000, "changes \(openedChanges()) turns \(turns)")
    }

    private var openedChanges: () -> Int = { 0 }

    // A presentation finishes on a later turn of the run loop, and a sheet cannot be dismissed
    // before it has.
    private func settle() {
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
    }

    private func tally() {
        counts["edits"]! += editor.edits
        counts["quietEdits"]! += editor.quietEdits
        counts["resyncs"]! += editor.resyncs
    }

    private func finish() {
        if ProcessInfo.processInfo.arguments.contains("-long") { tally() }
        let result: [String: Any] = [
            "steps": steps,
            "passed": steps.allSatisfy { $0["ok"] as? Bool == true },
            "timings": timings,
            "edits": counts["edits"]!, "quietEdits": counts["quietEdits"]!, "resyncs": counts["resyncs"]!,
            "textKit2": editor.textView.textLayoutManager != nil,
            "engineFailure": editor.engine.failure ?? NSNull(),
        ]
        let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("selftest.json")
        try? JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]).write(to: url)
        NSLog("plume selftest written to %@", url.path)
    }

    private func behaviour() {
        let view = editor.textView

        editor.caretAtEnd(of: 1)
        let quiet = editor.quietEdits
        editor.press(" Hello")
        check("typing is shown by the text view and needs no patch",
            texts()[1].hasSuffix("line. Hello") && editor.quietEdits == quiet + 6, texts()[1])

        let count = editor.blocks.count
        editor.press("\n")
        check("Return splits the block", editor.blocks.count == count + 1 && texts()[2] == "")

        editor.press("- ")
        check("\"- \" becomes a list item", containers(2) == ["bulletList", "listItem"] && texts()[2] == "", "\(containers(2))")

        editor.press("one\ntwo **bold**")
        check("**bold** becomes bold text",
            texts()[3] == "two bold" && editor.bold(at: 5, in: 3) && !editor.bold(at: 1, in: 3), texts()[3])

        editor.press("\n\n## Head")
        check("an empty item leaves the list, and \"## \" makes a heading",
            editor.blocks[4].type == "heading" && texts()[4] == "Head" && containers(4).isEmpty,
            "\(editor.blocks[4].type) \(texts()[4])")

        editor.press("\nx")
        editor.backspace()
        editor.backspace()
        check("Backspace at the start of a block joins it to the one before",
            texts()[4] == "Head" && editor.blocks.count == count + 3, "\(texts()[4]) \(editor.blocks.count)")

        editor.command("bold")
        editor.press("B")
        editor.command("bold")
        editor.press("n")
        check("bold switched on from the toolbar applies to what is typed next",
            texts()[4] == "HeadBn" && editor.blocks[4].runs.contains { $0.from == 4 && $0.to == 5 },
            "\(editor.blocks[4].runs)")

        editor.caret(block: 1, offset: 3)
        view.setMarkedText("にほ", selectedRange: NSRange(location: 2, length: 0))
        editor.flush()
        view.setMarkedText("日本", selectedRange: NSRange(location: 2, length: 0))
        editor.flush()
        let during = texts()[1]
        view.unmarkText()
        editor.flush()
        check("a composition goes through marked text and ends in the document",
            during.hasPrefix("One日本") && texts()[1].hasPrefix("One日本 UITextView"), texts()[1])

        editor.caret(block: 1, offset: 3)
        let before = view.selectedRange
        editor.remote(" Someone else typed this.")
        check("text from elsewhere arrives without moving the caret",
            view.selectedRange == before && texts().last!.hasSuffix("Someone else typed this."), texts().last!)

        if let task = editor.blocks.firstIndex(where: { $0.containers.contains { $0.type == "taskItem" } }) {
            let key = editor.blocks[task].containers.last!.key
            editor.send(["type": "event", "key": key, "name": "toggle"], setSelection: false)
            check("tapping a checkbox ticks its task",
                editor.blocks[task].containers.last!.style.marker?.checked == true)
        }

        editor.caret(block: 0, offset: 2, length: (editor.blocks[0].text as NSString).length - 2 + 1 + 3)
        editor.press("Z")
        check("typing over a selection across two blocks joins them",
            texts()[0].hasPrefix("PlZ"), texts()[0])

        // The text view's undo manager is the engine's history: it changes the document through
        // patches, and what UIKit would register for its own typing is never undone.
        let manager = view.undoManager
        let typed = texts()
        let canUndo = manager?.canUndo == true && editor.format?.canUndo == true
        manager?.undo()
        let undone = texts()
        manager?.redo()
        check("the text view's undo and redo are the engine's",
            manager is EngineUndoManager && canUndo && undone != typed && texts() == typed,
            "\(undone.prefix(2)) then \(texts().prefix(2))")

        let paragraph = editor.blocks.firstIndex { $0.type == "paragraph" && $0.containers.isEmpty && $0.kind == "text" }!
        editor.caretAtEnd(of: paragraph)
        let bold = editor.key("Meta-b")
        let marked = editor.format?.marks.contains("bold") == true
        let listed = editor.key("Meta-Shift-8")
        let inList = editor.blocks[paragraph].containers.map(\.type) == ["bulletList", "listItem"]
        editor.key("Meta-Shift-8")
        editor.key("Meta-b")
        let passed = editor.key("Meta-c")
        check("shortcuts go to the engine as keys, and what it does not handle stays with UIKit",
            bold && marked && listed && inList && !passed && editor.blocks[paragraph].containers.isEmpty,
            "bold \(bold) \(marked), list \(listed) \(inList), Cmd-C taken \(passed)")

        let blocks = editor.blocks.count
        editor.caretAtEnd(of: paragraph)
        editor.paste("first line\nsecond line")
        check("paste sends the pasteboard's text to the engine, which splits it into blocks",
            editor.blocks.count == blocks + 1 && texts()[paragraph].hasSuffix("first line")
                && texts()[paragraph + 1] == "second line",
            "\(texts()[paragraph]) | \(texts()[paragraph + 1])")

        editor.caret(block: paragraph + 1, offset: 0, length: 6)
        editor.copy(cut: false)
        let copied = UIPasteboard.general.string
        editor.caret(block: paragraph, offset: (texts()[paragraph] as NSString).length - 4, length: 4 + 1 + 7)
        editor.copy(cut: true)
        check("copy and cut put plain text on the pasteboard, and cut deletes through the engine",
            copied == "second" && UIPasteboard.general.string == "line\nsecond "
                && texts()[paragraph].hasSuffix("first line") && editor.blocks.count == blocks,
            "\(copied ?? "nil") | \(UIPasteboard.general.string ?? "nil") | \(texts()[paragraph])")
    }

    // Text typed where the view just deleted text takes the deleted text's marks; the engine
    // predicts that, so neither keystroke needs a patch.
    // The bar above the keyboard runs commands and shows what is on.
    private func formatBar() {
        let bar = controller.formatBar
        func button(_ label: String) -> UIButton? { bar.buttons.first { $0.0.label == label }?.1 }
        let paragraph = editor.blocks.lastIndex { $0.type == "paragraph" && $0.containers.isEmpty && $0.kind == "text" }!
        editor.caretAtEnd(of: paragraph)
        button("Bold")?.sendActions(for: .primaryActionTriggered)
        let on = editor.format?.marks.contains("bold") == true && button("Bold")?.isSelected == true
        button("Bold")?.sendActions(for: .primaryActionTriggered)
        button("Bulleted list")?.sendActions(for: .primaryActionTriggered)
        let listed = button("Bulleted list")?.isSelected == true && button("Indent")?.isEnabled == false
        button("Undo")?.sendActions(for: .primaryActionTriggered)
        check("the formatting bar above the keyboard runs commands and shows what is on",
            editor.textView.inputAccessoryView === bar && on && button("Bold")?.isSelected == false && listed
                && button("Bulleted list")?.isSelected == false && button("Undo")?.isEnabled == editor.format?.canUndo,
            "bold \(on) list \(listed)")
    }

    private func deletionKeepsMarks() {
        func italic(_ offset: Int, _ index: Int) -> Bool {
            let font = editor.attribute(.font, block: index, offset: offset) as? UIFont
            return font?.fontDescriptor.symbolicTraits.contains(.traitItalic) ?? false
        }
        guard let index = editor.blocks.firstIndex(where: { $0.text.hasPrefix("Another, with italic") }) else {
            return check("text typed where text was deleted takes its marks", false, "no italic item")
        }
        let at = (editor.blocks[index].text as NSString).range(of: "italic").location
        editor.caret(block: index, offset: at + 1)
        let quiet = editor.quietEdits
        editor.backspace()
        editor.press("I")
        check("text typed where text was deleted takes its marks, without a patch",
            editor.quietEdits == quiet + 2 && italic(at, index) && !italic(at - 1, index)
                && editor.blocks[index].runs.contains { $0.from == at && $0.marks.contains { $0.type == "italic" } },
            "\(editor.quietEdits - quiet) quiet, shown \(italic(at, index)) before \(italic(at - 1, index)) \(editor.blocks[index].text)")
    }

    private func lydie(done: @escaping () -> Void) {
        let view = editor.textView
        view.layoutIfNeeded()
        let index = { (type: String) in self.editor.blocks.firstIndex { $0.containers.contains { $0.type == type } }! }

        let note = editor.blocks[index("callout")]
        let fill = overlay("f" + note.containers[0].key, at: index("callout"))
        let title = fill?.subviews.first as? UILabel
        let first = editor.rect(block: index("callout"), length: 3)
        let second = editor.rect(block: index("callout") + 1, length: 3)
        check("a callout is one fill behind its blocks, with its title above them",
            fill != nil && title?.text == "Heads up" && fill!.frame.minY < first.minY - title!.frame.height
                && fill!.frame.maxY > second.maxY && behindText(fill!),
            "fill \(fill?.frame ?? .null) title \(title?.text ?? "none") text \(first) \(second)")

        let quote = index("blockquote")
        let bar = overlay("b" + editor.blocks[quote].containers[0].key, at: quote)
        let top = editor.rect(block: quote, length: 3)
        let bottom = editor.rect(block: quote + 1, length: 3)
        check("a quote bar runs unbroken over consecutive blocks",
            bar != nil && bar!.frame.minY <= top.minY && bar!.frame.maxY >= bottom.maxY
                && editor.blocks[quote + 1].containers[0].key == editor.blocks[quote].containers[0].key,
            "bar \(bar?.frame ?? .null) text \(top) \(bottom)")

        let item = editor.blocks.firstIndex { $0.text.hasPrefix("An item's first") }!
        let firstLine = editor.rect(block: item, length: 2)
        let secondLine = editor.rect(block: item + 1, length: 2)
        check("an item's second paragraph is indented under its first, without a marker of its own",
            abs(firstLine.minX - secondLine.minX) < 1 && firstLine.minX > 30
                && overlay("m" + editor.blocks[item + 1].containers[1].key, at: item) != nil
                && editor.blocks[item + 1].lead > 1,
            "\(firstLine.minX) \(secondLine.minX)")

        clipboardSteps()

        let attachments = view.textStorage.attachments()
        let objectTables = editor.blocks.contains { $0.type == "table" && $0.kind == "atom" }
        let table = attachments.first { if case .table = $0.content { return true } else { return false } }
        let card = attachments.first { if case .card = $0.content { return true } else { return false } }
        if objectTables, let at = editor.blocks.firstIndex(where: { $0.type == "table" }) { reveal(at) }
        let tableViews = view.descendants(TableView.self).count
        if let at = editor.blocks.firstIndex(where: { $0.type == "embed" }) { reveal(at) }
        check("a table (as an object, when the bundle draws them so) and an embed a card with its label",
            (!objectTables || (table != nil && tableViews > 0))
                && card?.accessibilityLabel == "Embedded Meeting notes" && view.descendants(CardView.self).count == 1,
            "\(attachments.map(\.accessibilityLabel))")

        let wiki = editor.blocks[1].atoms.first { $0.type == "wikiLink" }!
        let pill = editor.rect(block: 1, offset: wiki.at)
        let already = controller.opened.count
        editor.openLink(at: CGPoint(x: pill.midX, y: pill.midY))
        let linkAt = (editor.blocks[1].text as NSString).range(of: "a link").location
        let link = editor.rect(block: 1, offset: linkAt + 2)
        editor.openLink(at: CGPoint(x: link.midX, y: link.midY))
        let plain = editor.rect(block: 1, offset: 1)
        editor.openLink(at: CGPoint(x: plain.midX, y: plain.midY))
        let opened = Array(controller.opened.dropFirst(already))
        check("a tap on a wiki link or a link mark opens it; one on plain text does not",
            opened.count == 2 && opened[0].0 == "wikiLink" && opened[0].1["target"]?.string == "Roadmap"
                && opened[1].0 == "link" && opened[1].1["href"]?.string == "https://lydie.co",
            "\(opened.map { "\($0.0) \($0.1)" })")

        reveal(1)
        let told = editor.accessibleObjects.compactMap { $0 as? LinkElement }
        let before = controller.opened.count
        let page = told.first { $0.accessibilityLabel?.contains("Roadmap") == true }, web = told.first { $0.accessibilityLabel == "a link" }
        let isActivated = page?.accessibilityActivate() == true && web?.accessibilityActivate() == true
        check("VoiceOver finds the links on screen, and opens them without the caret in them",
            isActivated && controller.opened.dropFirst(before).map(\.0) == ["wikiLink", "link"] && told.allSatisfy { $0.accessibilityTraits.contains(.link) && !$0.accessibilityFrame.isEmpty },
            "\(told.map { "\($0.accessibilityLabel ?? "") \($0.accessibilityFrame)" })")

        let heading = editor.attribute(.accessibilityTextHeadingLevel, block: 0) as? Int
        let task = index("taskItem")
        let bullet = overlay("m" + editor.blocks[item].containers[1].key, at: item)
        let box = overlay("m" + editor.blocks[task].containers[1].key, at: task) as? UIButton
        editor.caret(block: task + 1, offset: 2)
        let actions = view.accessibilityCustomActions?.map(\.name) ?? []
        check("headings, objects and markers are labelled for VoiceOver",
            heading == 1 && box?.accessibilityLabel == "checked" && box?.accessibilityTraits.contains(.button) == true
                && bullet?.accessibilityLabel == "bullet"
                && attachments.contains { $0.accessibilityLabel == "Link to Roadmap" }
                && actions == ["Mark as done"],
            "heading \(String(describing: heading)) box \(box?.accessibilityLabel ?? "none") bullet \(bullet?.accessibilityLabel ?? "none") actions \(actions)")

        box?.sendActions(for: .touchUpInside)
        check("the checkbox button ticks its task off",
            editor.blocks[task].containers[1].style.marker?.checked == false)

        editor.caret(block: item, offset: 0)
        editor.command("taskList")
        reveal(item)
        let drawn = Set(editor.overlays.values.map(ObjectIdentifier.init))
        let stale = view.subviews.filter { ($0 is UILabel || $0 is UIButton) && !drawn.contains(ObjectIdentifier($0)) }
        check("a bullet turned into a task leaves no bullet behind",
            editor.blocks[item].containers.last?.style.marker?.kind == "checkbox" && stale.isEmpty,
            "\(containers(item)) left \(stale.map { ($0 as? UILabel)?.text ?? "button" })")
        editor.command("undo")

        let opens = controller.opened.count
        let wikiAt = editor.blocks[1].atoms.first { $0.type == "wikiLink" }!.at
        editor.caret(block: 1, offset: wikiAt + 1)
        editor.key("Meta-Enter")
        let linkText = (editor.blocks[1].text as NSString).range(of: "a link").location
        editor.caret(block: 1, offset: linkText, length: 6)
        let asks = controller.requested.count
        editor.key("Meta-k")
        let asked = controller.requested.dropFirst(asks).first
        check("Mod-Enter on a wiki link and Mod-k reach the host as requests",
            controller.opened.dropFirst(opens).first?.1["target"]?.string == "Roadmap" && asked?.0 == "editLink",
            "opened \(controller.opened.dropFirst(opens).map(\.0)) asked \(controller.requested.dropFirst(asks).map(\.0)) \(asked?.1 ?? .null)")

        settle()
        let linkSheet = editor.presentedSheet
        let address = linkSheet?.text.text
        linkSheet?.text.text = "https://plume.dev"
        linkSheet?.done()
        settle()
        let relinked = editor.blocks[1].runs.first { $0.marks.contains { $0.type == "link" } }?.marks.first?.attrs["href"]?.string
        check("Mod-k's sheet shows the link's address, and Done sets the new one",
            address == "https://lydie.co" && relinked == "https://plume.dev",
            "sheet \(linkSheet != nil) showed \(address ?? "none") now \(relinked ?? "none")")

        editor.decorate(group: "threads", [["id": "thread", "type": "comment", "from": 1, "to": 13]])
        editor.caret(block: 0, offset: 3)
        let quietBefore = editor.quietEdits
        editor.press("x")
        check("text typed inside a decorated range takes its background, without a patch",
            editor.attribute(.backgroundColor, block: 0, offset: 3) != nil && editor.quietEdits == quietBefore + 1
                && editor.blocks[0].decorations.first.map { $0.from == 0 && $0.to == 13 } == true,
            "\(editor.blocks[0].text) \(editor.blocks[0].decorations.map { "\($0.from)-\($0.to)" })")
        editor.backspace()
        editor.decorate(group: "threads", [])
        commentSteps()

        // Typing ahead: `[[` picks a page, `/` a block kind.
        let ahead = editor.blocks.firstIndex { $0.text == "Before the fold." }!
        editor.caretAtEnd(of: ahead)
        editor.press(" [[Road")
        let picking = editor.typeahead
        if let picking { editor.complete(picking, command: "insertWikiLink", args: ["target": "Roadmap"]) }
        let linked = editor.blocks[ahead]
        check("typing [[ reports the query, and picking a page puts a wiki link in its place",
            picking?.trigger == "[[" && picking?.query == "Road" && editor.typeahead == nil
                && linked.text == "Before the fold. \u{FFFC}" && linked.atoms.first?.attrs["target"]?.string == "Roadmap",
            "\(String(describing: picking)) → \(linked.text) \(linked.atoms.map(\.type))")
        editor.typeaheadTriggers = ["[["]
        editor.press("\n/head")
        let offered = editor.typeahead
        check("a slash is only a slash where the embedder asks for no menu", offered == nil && editor.selection.flatMap { editor.blockIndex($0.head.block) }.map { editor.blocks[$0].text } == "/head",
            "\(String(describing: offered))")
        for _ in 0..<6 { editor.backspace() }
        editor.typeaheadTriggers = ["[[", "/"]
        editor.press("\n/head")
        let slash = editor.typeahead
        if let slash { editor.complete(slash, command: "heading", args: ["level": 2]) }
        let made = editor.selection.flatMap { editor.blockIndex($0.head.block) }.map { editor.blocks[$0] }
        check("typing / at a line's start reports the query, and picking a kind turns the line into it",
            slash?.trigger == "/" && slash?.query == "head" && made?.type == "heading" && made?.text == ""
                && made?.attrs["level"]?.int == 2 && editor.typeahead == nil,
            "\(String(describing: slash)) → \(made?.type ?? "none") \(made?.text ?? "")")
        editor.backspace()
        editor.backspace()

        // Arrows the engine moves itself, and only those.
        let sentBefore = editor.keysSent
        editor.caret(block: 1, offset: 2)
        let middle = editor.hardwareKey("ArrowDown")
        let code = editor.blocks.firstIndex { $0.code && $0.text == "let last = true" }!
        editor.caretAtEnd(of: code)
        let count = editor.blocks.count
        let left = editor.hardwareKey("ArrowDown")
        let below = editor.selection.flatMap { editor.blockIndex($0.head.block) }
        check("ArrowDown at the end of a code block that ends its callout adds a line below, inside it",
            !middle && left && editor.keysSent == sentBefore + 1 && editor.blocks.count == count + 1
                && below == code + 1 && editor.blocks[code + 1].containers.map(\.key) == editor.blocks[code].containers.map(\.key),
            "middle \(middle) left \(left) sent \(editor.keysSent - sentBefore) below \(String(describing: below))")
        editor.backspace()
        let beforeFold = editor.blocks.firstIndex { $0.text.hasPrefix("Before the fold.") }!
        editor.caretAtEnd(of: beforeFold)
        let sent = editor.keysSent
        editor.hardwareKey("ArrowRight")
        check("ArrowRight before a fold block goes to the engine",
            editor.keysSent == sent + 1 && editor.blocks[beforeFold + 1].type == "fold")

        // Escape selects the block, which is then tinted, without a caret.
        let quoteLine = editor.blocks.firstIndex { $0.text == "A quote over two paragraphs" }!
        editor.caret(block: quoteLine, offset: 3)
        editor.hardwareKey("Escape")
        let tint = overlay("s", at: quoteLine)
        let selected = editor.selection?.blocks == true && editor.caretHidden
        let tinted = tint.map { $0.frame.minY <= editor.rect(block: quoteLine).minY && $0.frame.maxY >= editor.rect(block: quoteLine + 1).maxY } ?? false
        editor.hardwareKey("Shift-ArrowDown")
        let grown = editor.selection.map { $0.blocks && $0.head.block != editor.blocks[quoteLine + 1].key } ?? false
        editor.press("x")
        view.layoutIfNeeded()
        check("Escape selects the block (tinted, no caret), Shift-ArrowDown grows it, and a letter does nothing",
            selected && tinted && grown && editor.selection?.blocks == true && editor.caretHidden
                && editor.blocks[quoteLine].text == "A quote over two paragraphs",
            "selected \(selected) tinted \(tinted) grown \(grown) then \(editor.blocks[quoteLine].text)")

        let last = editor.blocks.lastIndex { $0.text == "The end." }!
        let total = editor.blocks.count
        editor.selectBlocks(last, last)
        let handled = editor.selection?.blocks == true
        let what = editor.selection.map { "\(editor.blockIndex($0.anchor.block) ?? -1):\($0.anchor.offset)-\(editor.blockIndex($0.head.block) ?? -1):\($0.head.offset) of \(last)" } ?? "none"
        let key = editor.hardwareKey("Backspace")
        check("blocks selected from a handle go with Backspace",
            // When it is the last, Lydie's preset keeps an empty paragraph in its place.
            handled && key && !editor.blocks.contains { $0.text == "The end." } && editor.blocks.count <= total,
            "selected \(handled) \(what) key \(key) \(editor.blocks.count) of \(total) \(editor.blocks.suffix(3).map(\.text))")

        editor.decorate(group: "find", [["id": "match", "type": "match", "from": 1, "to": 6]])
        editor.decorate(group: "presence", [[
            "id": "maya", "type": "caret", "from": 10, "to": 10, "attrs": ["name": "Maya", "color": "#AF52DE"],
        ]])
        // The first line in view: overlays are drawn for what is near the screen.
        reveal(0)
        let found = editor.attribute(.backgroundColor, block: 0, offset: 2) != nil
            && editor.attribute(.backgroundColor, block: 0, offset: 7) == nil
        let caret = editor.overlays["cmaya"]
        let name = caret?.subviews.compactMap { $0 as? UILabel }.first?.text
        let place = editor.rect(block: 0, offset: 9)
        check("decorations: a range gets a background, a caret is drawn with its name",
            found && name == "Maya" && abs((caret?.frame.minX ?? 0) + 1 - place.minX) < 2,
            "background \(found) caret \(caret?.frame ?? .null) name \(name ?? "none") at \(place)")
        editor.decorate(group: "presence", [])
        view.layoutIfNeeded()
        check("a caret that is gone is taken away", editor.overlays["cmaya"] == nil)

        let fold = editor.blocks.firstIndex { $0.type == "fold" }
        var unfolded = false
        var foundRow = false
        if let fold {
            reveal(fold)
            let row = view.descendants(UIButton.self).first { $0.accessibilityLabel == editor.blocks[fold].label }
            row?.sendActions(for: .primaryActionTriggered)
            foundRow = row != nil
            unfolded = row != nil && !editor.blocks.contains { $0.type == "fold" }
                && editor.blocks.contains { $0.text == "Hidden until unfolded." }
        }
        check("a folded callout shows a fold row, and tapping it unfolds the callout",
            fold != nil && unfolded, "row \(foundRow) \(fold.map { editor.blocks[$0].label ?? "" } ?? "no fold block")")

        let gradient = attachments.first { if case .image(let src, _, _) = $0.content { return src.hasPrefix("file:") } else { return false } }!
        let missing = attachments.first { if case .image(let src, _, _) = $0.content { return src.hasPrefix("https:") } else { return false } }!
        let placeholderHeight = gradient.size(width: 300).height
        func objectView(_ type: String) -> UIView? {
            guard let index = editor.blocks.firstIndex(where: { $0.type == type }) else { return nil }
            reveal(index)
            let attachment = view.textStorage.attachments().first { $0.block == editor.blocks[index].key }
            return editor.overlays.first { $0.key.hasPrefix("o") && $0.value.frame.contains(editor.rect(block: index).center) }?.value
                ?? attachment.flatMap { _ in nil }
        }
        let embed = objectView("embed")
        let picked = embed.map { editor.selectObject(at: $0.center) } ?? false
        view.layoutIfNeeded()
        let node = editor.selection.map { $0.anchor.block == $0.head.block && abs($0.head.offset - $0.anchor.offset) == 1 } ?? false
        let ring = (embed?.layer.borderWidth ?? 0) > 0
        editor.backspace()
        check("tapping an embed selects it with a ring, and Backspace deletes it",
            picked && node && ring && !editor.blocks.contains { $0.type == "embed" },
            "picked \(picked) node \(node) ring \(ring) \(editor.blocks.map(\.type))")

        let rule = objectView("horizontalRule")
        let ruled = rule.map { editor.selectObject(at: $0.center) } ?? false
        let rules = editor.blocks.filter { $0.type == "horizontalRule" }.count
        editor.press("x")
        check("typing over a selected divider replaces it",
            ruled && editor.blocks.filter { $0.type == "horizontalRule" }.count == rules - 1
                && editor.blocks.contains { $0.text == "x" },
            "picked \(ruled) \(editor.blocks.map { "\($0.type):\($0.text.prefix(8))" })")

        if objectTables {
            let tableIndex = editor.blocks.firstIndex { $0.type == "table" }!
            let grid = objectView("table")
            let point = grid.map { CGPoint(x: $0.frame.minX + $0.frame.width * 0.75, y: $0.frame.maxY - 6) } ?? .zero
            let hit = editor.tableCell(at: point)
            let sheetOpened = editor.openCell(at: point)
            settle()
            var presented: UIViewController? = view.window?.rootViewController
            while let next = presented?.presentedViewController { presented = next }
            let sheet = (presented as? UINavigationController)?.viewControllers.first as? CellEditor
            sheet?.loadViewIfNeeded()
            let shown = sheet?.text.text
            sheet?.text.text = "UIKit"
            sheet?.done()
            settle()
            let rows = editor.blocks[tableIndex].view?["props"]?["rows"]?.array?.map { $0.array?.compactMap(\.string) ?? [] }
            check("a tap on a table cell opens it in a sheet, and Done replaces that cell's text",
                hit?.row == 2 && hit?.column == 1 && sheetOpened && shown == "UITextView"
                    && rows?.last == ["Adapter", "UIKit"] && rows?.first == ["Part", "Runs in"],
                "cell \(String(describing: hit)) sheet \(sheet != nil) shown \(shown ?? "none") rows \(String(describing: rows))")

        } else {
            gridSteps()
            deviceSteps()
        }
        autocorrectSteps()
        insetSteps()

        // Images load when their view is first laid out: show the end of the page too.
        view.scrollRangeToVisible(NSRange(location: view.textStorage.length - 1, length: 0))
        view.layoutIfNeeded()
        let deadline = Date().addingTimeInterval(8)
        func wait() {
            if (gradient.loaded == nil || !missing.failed) && Date() < deadline {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: wait)
                return
            }
            if let at = editor.blocks.firstIndex(where: { $0.key == gradient.block }) { reveal(at) }
            let images = view.descendants(ImageObjectView.self)
            check("images load from file URLs, keep their alt text when they cannot, and take their size",
                gradient.loaded != nil && missing.failed && !images.isEmpty
                    && abs(gradient.size(width: 300).height - 149) < 1 && placeholderHeight != 149,
                "loaded \(gradient.loaded != nil) failed \(missing.failed) views \(images.count) \(gradient.size(width: 300))")
            // Last: a new size rebuilds every attachment.
            if #available(iOS 17.0, *) {
                // Away from the size this run started at: larger from a small one, smaller from a large one.
                let body = editor.rect(block: index("callout"), length: 1).height
                let large = view.traitCollection.preferredContentSizeCategory >= .accessibilityMedium
                view.traitOverrides.preferredContentSizeCategory = large ? .small : .accessibilityLarge
                view.layoutIfNeeded()
                let other = editor.rect(block: index("callout"), length: 1).height
                view.traitOverrides.remove(UITraitPreferredContentSizeCategory.self)
                view.layoutIfNeeded()
                let back = editor.rect(block: index("callout"), length: 1).height
                check("text follows Dynamic Type, and back",
                    (large ? other * 1.4 < body : other > body * 1.4) && abs(back - body) < 1, "\(body) → \(other) → \(back)")
            }
            done()
        }
        wait()
    }

    // Below the text view's own subviews, so the fill is drawn under the text.
    private func behindText(_ fill: UIView) -> Bool {
        let views = editor.textView.subviews
        let drawn = Set(editor.overlays.values.map(ObjectIdentifier.init))
        guard let at = views.firstIndex(of: fill), let text = views.firstIndex(where: { !drawn.contains(ObjectIdentifier($0)) })
        else { return false }
        return at < text
    }

    // A table drawn as a grid of cell text views, edited in place through the engine's cell keys.
    private func gridSteps() {
        let view = editor.textView
        let tables = editor.blocks.compactMap { $0.gridCell?.table.key }
        let cells = editor.blocks.indices.filter { editor.blocks[$0].gridCell?.table.key == tables.first }
        guard let firstCell = cells.first, let lastCell = cells.last else {
            return check("a table is drawn as a grid of cell text views", false, "no cell blocks")
        }
        reveal(firstCell)
        let grid = view.subviews.compactMap { $0 as? GridView }.first { $0.table == tables.first }
        let labels = grid?.labels ?? [:]
        let shown = cells.allSatisfy { labels[editor.blocks[$0].key]?.block?.text == editor.blocks[$0].text }
        let hidden = ((editor.attribute(.font, block: firstCell) as? UIFont)?.pointSize ?? 99) < 1
        let below = editor.rect(block: lastCell + 1).minY
        check("a table is drawn as a grid of its cells' text over the room its hidden cells keep",
            grid != nil && labels.count == cells.count && shown && hidden && (grid?.frame.height ?? 0) > 60
                // As wide as the page, or wider (then it scrolls) when its columns' least width is.
                && (grid?.contentSize.width ?? 0) >= (grid?.frame.width ?? .infinity) - 2
                && below >= (grid?.frame.maxY ?? .infinity),
            "grid \(grid?.frame ?? .null) content \(grid?.contentSize ?? .zero) labels \(labels.count) of \(cells.count) shown \(shown) hidden \(hidden) next at \(below)")

        // The keyboard reads the page's text around the caret (UITextInput): with the caret after
        // the table, the text before it has no cell's words, only placeholders.
        let afterTable = (lastCell + 1..<editor.blocks.count).first { editor.blocks[$0].gridCell == nil && editor.blocks[$0].kind == "text" }
        var context = ""
        if let afterTable {
            editor.caret(block: afterTable, offset: 0)
            if let caret = view.selectedTextRange?.start, let from = view.position(from: caret, offset: -60),
                let range = view.textRange(from: from, to: caret)
            {
                context = view.text(in: range) ?? ""
            }
        }
        let cellWords = cells.map { editor.blocks[$0].text }.filter { !$0.isEmpty }
        check("the page's text holds no cell's words, so the keyboard cannot read or learn them",
            !context.isEmpty && cellWords.allSatisfy { !context.contains($0) } && !view.textStorage.string.contains("JavaScriptCore"),
            "before the caret: \(context.debugDescription)")

        // A table wider than the page scrolls sideways.
        let wideCell = editor.blocks.firstIndex { $0.text == "Week" }
        if let wideCell { reveal(wideCell) }
        let wide = view.subviews.compactMap { $0 as? GridView }.first { $0.table != tables.first }
        check("a table wider than the page scrolls sideways",
            wide != nil && (wide?.contentSize.width ?? 0) > (wide?.frame.width ?? .infinity) + 50,
            "content \(wide?.contentSize ?? .zero) frame \(wide?.frame ?? .null)")
        reveal(firstCell)

        guard let engineCell = cells.first(where: { editor.blocks[$0].text == "Engine" }),
            let label = labels[editor.blocks[engineCell].key], let grid
        else { return check("typing in a cell", false, "no Engine cell") }
        // A tap at the end of the cell's text, as a finger would.
        let tap = label.convert(CGPoint(x: label.bounds.width - 2, y: label.bounds.midY), to: grid)
        editor.enterCell(editor.blocks[engineCell].key, at: tap)
        guard let cellView = editor.activeCellView() else { return check("a tap puts the cell editor in a cell", false, "no cell editor") }
        check("a tap on a cell puts the cell editor there, over its hidden label, caret at the end",
            cellView.superview === label.superview && label.isHidden && cellView.selectedRange == NSRange(location: 6, length: 0)
                && editor.selection?.head.block == editor.blocks[engineCell].key && editor.selection?.head.offset == 6,
            "range \(cellView.selectedRange) head \(String(describing: editor.selection?.head))")
        let quiet = editor.quietEdits
        cellView.insertText("X")
        check("typing in a cell is shown by its text view and needs no patch",
            editor.blocks[engineCell].text == "EngineX" && editor.quietEdits == quiet + 1 && editor.activeCell == editor.blocks[engineCell].key,
            "\(editor.blocks[engineCell].text) quiet \(editor.quietEdits - quiet)")

        let tabbed = editor.cellKey("Tab", in: cellView)
        let next = cells.first { editor.blocks[$0].text == "JavaScriptCore" }.map { editor.blocks[$0].key }
        let nextView = editor.activeCellView()
        check("Tab goes to the next cell, its text selected, in the same cell editor moved there",
            tabbed && editor.activeCell == next && nextView === cellView && cellView.isFirstResponder
                && cellView.selectedRange == NSRange(location: 0, length: 14) && cellView.text == "JavaScriptCore"
                && label.isHidden == false && label.block?.text == "EngineX",
            "active \(editor.activeCell ?? "none") range \(cellView.selectedRange) text \(cellView.text ?? "")")

        editor.cellKey("Shift-ArrowDown", in: cellView)
        for _ in 0..<2 { view.layoutIfNeeded() }
        check("Shift-ArrowDown selects cells, which are tinted",
            editor.selection?.cells == true && grid.tintedCells >= 2,
            "cells \(editor.selection?.cells == true) tinted \(grid.tintedCells)")

        editor.caret(block: 0, offset: 0)
        check("the page's text takes the keyboard back from the grid",
            view.isFirstResponder && editor.activeCell == nil && editor.selection?.head.block == editor.blocks[0].key
                && grid.tintedCells == 0)

        // A selection dragged in the page's text from the block above the table into a cell takes
        // the whole table, as Notes does: its end moves past the table and every cell is tinted.
        let before = firstCell - 1
        let into = editor.start(engineCell) + 2
        editor.caret(block: before, offset: 0, length: into - editor.start(before))
        for _ in 0..<2 { view.layoutIfNeeded() }
        // The next table follows at once: the selection goes past both.
        // The engine puts the end in the first text after the tables (past an object there).
        let afterIndex = (lastCell + 1..<editor.blocks.count).first { editor.blocks[$0].gridCell == nil && editor.blocks[$0].kind == "text" }
        let after = afterIndex.map { editor.blocks[$0].key }
        let range = view.selectedRange
        let copied = editor.engine.copy()?["text"] as? String ?? ""
        check("a selection from a paragraph into a cell takes the whole table",
            editor.selection?.anchor == Point(block: editor.blocks[before].key, offset: 0)
                && editor.selection?.head == after.map { Point(block: $0, offset: 0) }
                && range.location == editor.start(before) && NSMaxRange(range) == afterIndex.map { editor.start($0) }
                && grid.tintedCells == Set(cells.compactMap { index in editor.blocks[index].gridCell.map { editor.blocks[index].containers[$0.depth].key } }).count
                && copied.contains("JavaScriptCore") && copied.contains("UITextView"),
            "selection \(String(describing: editor.selection)) range \(range) tinted \(grid.tintedCells) copied \(copied.prefix(80))")
        editor.caret(block: 0, offset: 0)
        for _ in 0..<2 { view.layoutIfNeeded() }
        check("leaving the selection clears the table's tint", grid.tintedCells == 0, "tinted \(grid.tintedCells)")
    }

    // The keyboard changes text it did not just type: autocorrection, predictions, an input method's
    // conversions. Each is made with the UITextInput calls the keyboard makes, on the page (or a cell)
    // and on a plain UITextView with the same text, which says where UIKit leaves the caret.
    private func autocorrectSteps() {
        typealias Edit = (_ view: UITextView, _ start: Int) -> Void
        func span(_ view: UITextView, _ from: Int, _ length: Int) -> UITextRange {
            let start = view.position(from: view.beginningOfDocument, offset: from)!
            return view.textRange(from: start, to: view.position(from: start, offset: length)!)!
        }
        func compare(_ name: String, in view: UITextView, block key: String, base: Int, _ edit: Edit) {
            let index = editor.blockIndex(key)!
            let control = UITextView(usingTextLayoutManager: true)
            control.smartInsertDeleteType = .no
            control.font = editor.styles.body
            controller.view.addSubview(control)
            defer { control.removeFromSuperview() }
            control.text = editor.blocks[index].text
            control.selectedRange = NSRange(location: view.selectedRange.location - base, length: 0)
            edit(control, 0)
            edit(view, base)
            editor.flush()
            let at = NSRange(location: view.selectedRange.location - base, length: view.selectedRange.length)
            // What UIKit says after its own work (a selection change delivered late) is read too.
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
            let later = NSRange(location: view.selectedRange.location - base, length: view.selectedRange.length)
            let block = editor.blockIndex(key).map { editor.blocks[$0].text } ?? ""
            let wanted = SelectionRange(
                anchor: Point(block: key, offset: control.selectedRange.location),
                head: Point(block: key, offset: NSMaxRange(control.selectedRange)))
            let engine = editor.engine.snapshot().selection
            check("\(name): the caret is where UIKit leaves it, for the view and the engine",
                block == control.text && at == control.selectedRange && later == at && engine == wanted && editor.selection == wanted
                    && !editor.isComposing,
                "text \(block.debugDescription) UIKit \(control.text.debugDescription) \(control.selectedRange) view \(at) later \(later) "
                    + "engine \(engine.map { "\($0.anchor.offset)-\($0.head.offset)" } ?? "none")")
        }
        // A new line holding `text`, the caret after its first `caret` characters.
        func line(_ text: String, caret: Int) -> String {
            let last = editor.blocks.lastIndex { $0.kind == "text" && $0.containers.isEmpty }!
            editor.caretAtEnd(of: last)
            editor.press("\n" + text)
            let key = editor.selection!.head.block
            editor.caret(block: editor.blockIndex(key)!, offset: caret)
            return key
        }
        let view = editor.textView
        func page(_ name: String, _ text: String, caret: Int, prepare: ((Int) -> Void)? = nil, _ edit: Edit) {
            let key = line(text, caret: caret)
            prepare?(editor.blockIndex(key)!)
            compare(name, in: view, block: key, base: editor.start(editor.blockIndex(key)!), edit)
        }

        page("autocorrection to a longer word", "helo", caret: 4) { view, at in view.replace(span(view, at, 4), withText: "hello") }
        page("autocorrection to a shorter word", "helllo", caret: 6) { view, at in view.replace(span(view, at, 6), withText: "hello") }
        page("autocorrection, then the space that asked for it", "helo", caret: 4) { view, at in
            view.replace(span(view, at, 4), withText: "hello")
            view.insertText(" ")
        }
        page("a prediction that completes a word", "hel", caret: 3) { view, at in
            view.selectedTextRange = span(view, at, 3)
            view.insertText("hello ")
        }
        page("a prediction put in with replace", "hel", caret: 3) { view, at in view.replace(span(view, at, 3), withText: "hello ") }
        page("autocorrection in the middle of a line", "say helo to them", caret: 8) { view, at in
            view.replace(span(view, at + 4, 4), withText: "hello")
        }
        page("autocorrection behind the caret", "helo and", caret: 8) { view, at in view.replace(span(view, at, 4), withText: "hello") }
        page("autocorrection in bold text", "say helo to them", caret: 8, prepare: { [self] index in
            editor.caret(block: index, offset: 0, length: 16)
            editor.command("bold")
            editor.caret(block: index, offset: 8)
        }) { view, at in view.replace(span(view, at + 4, 4), withText: "hello") }
        for (typed, corrected) in [("im", "I'm"), ("Im", "I\u{2019}m"), ("dont", "don't")] {
            page("\(typed) corrected to \(corrected)", "so \(typed)", caret: 3 + typed.count) { view, at in
                view.replace(span(view, at + 3, typed.count), withText: corrected)
            }
            page("\(typed) corrected to \(corrected), then its space", "so \(typed)", caret: 3 + typed.count) { view, at in
                view.replace(span(view, at + 3, typed.count), withText: corrected)
                view.insertText(" ")
            }
        }
        page("a straight apostrophe made curly", "I'", caret: 2) { view, at in view.replace(span(view, at + 1, 1), withText: "\u{2019}") }
        page("two hyphens made a dash", "so --", caret: 5) { view, at in view.replace(span(view, at + 3, 2), withText: "\u{2014}") }
        page("two spaces made a period, after a correction", "so dont", caret: 7) { view, at in
            view.replace(span(view, at + 3, 4), withText: "don't")
            view.insertText(" ")
            view.replace(span(view, at + 8, 1), withText: ". ")
        }
        page("two changes before one flush", "helo", caret: 4) { view, at in
            view.textStorage.replaceCharacters(in: NSRange(location: at, length: 4), with: "hello")
            view.textStorage.replaceCharacters(in: NSRange(location: at + 5, length: 0), with: " ")
            view.selectedRange = NSRange(location: at + 6, length: 0)
        }
        page("a conversion that changes the middle of the marked text", "", caret: 0) { view, _ in
            view.setMarkedText("かな", selectedRange: NSRange(location: 2, length: 0))
            view.setMarkedText("かんな", selectedRange: NSRange(location: 3, length: 0))
            view.unmarkText()
        }

        // A list item right after its rule fired.
        let item = line("", caret: 0)
        editor.press("- helo")
        let inList = editor.blocks[editor.blockIndex(editor.selection!.head.block)!].containers.contains { $0.type == "listItem" }
        check("the rule made the line a list item", inList, "from \(item)")
        let itemKey = editor.selection!.head.block
        compare("autocorrection in a list item its rule just made", in: view, block: itemKey, base: editor.start(editor.blockIndex(itemKey)!)) {
            view, at in view.replace(span(view, at, 4), withText: "hello")
        }

        guard let cellIndex = editor.blocks.lastIndex(where: { $0.gridCell != nil }) else { return }
        let key = editor.blocks[cellIndex].key
        func cell(_ name: String, _ text: String, _ edit: Edit) {
            editor.enterCell(key)
            guard let view = editor.activeCellView() else { return check(name, false, "no cell editor") }
            view.selectedRange = NSRange(location: 0, length: view.textStorage.length)
            editor.pressInCell(text)
            compare(name, in: view, block: key, base: 0, edit)
        }
        cell("autocorrection in a table cell", "say helo") { view, at in view.replace(span(view, at + 4, 4), withText: "hello") }
        cell("a prediction in a table cell", "hel") { view, at in
            view.selectedTextRange = span(view, at, 3)
            view.insertText("hello ")
        }
        cell("a conversion in a table cell", "x") { view, _ in
            view.setMarkedText("かな", selectedRange: NSRange(location: 2, length: 0))
            view.setMarkedText("かんな", selectedRange: NSRange(location: 3, length: 0))
            view.unmarkText()
        }
        editor.caret(block: 0, offset: 0)
    }

    // The page's head grows and shrinks over the text while its properties are edited.
    private func insetSteps() {
        let view = editor.textView
        let old = view.textContainerInset
        let block = editor.blocks.lastIndex { $0.kind == "text" && $0.containers.isEmpty && $0.length > 0 }!
        func onScreen() -> CGFloat { editor.rect(block: block).minY - view.contentOffset.y }
        view.resignFirstResponder()
        reveal(block)
        let scrolled = onScreen()
        editor.setInsets(top: old.top + 60, bottom: old.bottom)
        let grown = onScreen()
        editor.setInsets(top: old.top, bottom: old.bottom)
        check("scrolled down, the text stays where it is when the head's height changes",
            view.contentOffset.y > old.top && abs(grown - scrolled) < 1 && abs(onScreen() - scrolled) < 1,
            "at \(scrolled), grown \(grown), back \(onScreen())")
        view.contentOffset.y = 0
        view.layoutIfNeeded()
        let top = editor.rect(block: 0).minY
        editor.setInsets(top: old.top + 60, bottom: old.bottom)
        check("at the top of the page the text moves down with its head",
            view.contentOffset.y == 0 && abs(editor.rect(block: 0).minY - top - 60) < 1, "offset \(view.contentOffset.y)")
        editor.setInsets(top: old.top, bottom: old.bottom)
        editor.caret(block: 0, offset: 0)
        view.becomeFirstResponder()
    }

    // Comments: marked by their quotes, opened by a tap, and begun from the edit menu.
    private func commentSteps() {
        guard let index = editor.blocks.firstIndex(where: { $0.kind == "text" && $0.gridCell == nil && $0.text.count > 8 }) else { return check("a line to comment on", false) }
        let quote = String(editor.blocks[index].text.prefix(5))
        let missing = editor.decorate(group: "comments", [
            ["id": "here", "type": "comment", "quote": ["quote": quote], "attrs": ["current": true]],
            ["id": "gone", "type": "comment", "quote": ["quote": "no such passage"], "attrs": ["current": false]],
        ])
        let marked = editor.blocks.flatMap(\.decorations).filter { $0.group == "comments" }.map(\.id)
        check("a comment is marked where its quote is, and told of where it is not", Set(marked) == ["here"] && missing == ["gone"], "\(marked) \(missing)")
        let place = editor.blocks.firstIndex { $0.decorations.contains { $0.id == "here" } } ?? index
        let mark = editor.blocks[place].decorations.first { $0.id == "here" }
        reveal(place)
        func point(_ offset: Int) -> CGPoint {
            let view = editor.textView
            let caret = view.caretRect(for: view.position(from: view.beginningOfDocument, offset: editor.start(place) + offset)!)
            return CGPoint(x: caret.midX, y: caret.midY)
        }
        let inside = editor.comment(at: point((mark?.from ?? 0) + 2)), beside = editor.comment(at: point(editor.blocks[place].text.utf16.count))
        check("a tap on its passage is on the comment, and one after it is not", inside == "here" && beside == nil, "\(inside ?? "none") \(beside ?? "none")")
        let range = NSRange(location: editor.start(place) + (mark?.from ?? 0), length: (mark?.to ?? 0) - (mark?.from ?? 0))
        let without = editor.editMenu(range, [])
        editor.onComment = { _ in }
        let titles = editor.editMenu(range, [])?.children.map(\.title) ?? []
        editor.onComment = nil
        check("the edit menu offers a comment only where one can be made", without == nil && titles == ["Comment"], "\(titles)")
        let told = editor.commented(in: [editor.blocks[place].key])["here"]
        check("a commented passage is read as it is now", told?["quote"]?.string == quote, "\(String(describing: told))")
        editor.decorate(group: "comments", [])
    }

    // The host answers where an image is later, or not yet; an address that ended is asked for again.
    private func imageSteps(done: @escaping () -> Void) {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let png = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 20), format: format).pngData { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 40, height: 20))
        }
        let good = FileManager.default.temporaryDirectory.appendingPathComponent("selftest-image.png")
        try? png.write(to: good)
        let gone = FileManager.default.temporaryDirectory.appendingPathComponent("no-such-image.png")
        func image(_ src: String) -> [String: Any] { ["type": "image", "attrs": ["src": src, "alt": src]] }
        let lines: [[String: Any]] = (0..<120).map { ["type": "paragraph", "content": [["type": "text", "text": "Line \($0)"]]] }
        let cell: [String: Any] = ["type": "tableCell", "content": [
            ["type": "paragraph", "content": [["type": "text", "text": "First"]]], image("slow"),
            ["type": "bulletList", "content": [["type": "listItem", "content": [["type": "paragraph", "content": [["type": "text", "text": "Item"]]]]]]],
        ]]
        let doc: [String: Any] = ["type": "doc", "content": [
            image("slow"), image("ended"), image("later"), ["type": "table", "content": [["type": "tableRow", "content": [cell]]]],
        ] + lines]
        PlumeEditor.clearImages()
        editor = controller.install(lydie: true, doc: ["type": "doc", "content": [["type": "paragraph"]]], bundle: "hosted-grid")
        var asked: [String] = []
        var online = false
        editor.resolveImage = { src, fresh, answer in
            asked.append(fresh ? "\(src) again" : src)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                switch src {
                case "ended": answer(.url(fresh ? good : gone))
                case "later": answer(online ? .url(good) : .later)
                default: answer(.url(good))
                }
            }
        }
        editor.imageScope = "a page"
        editor.load(doc: doc)
        let view = editor.textView
        view.layoutIfNeeded()
        let first = editor.imageStates
        later { [self] in
        view.layoutIfNeeded()
        check("images show their alt text until the host answers, and an address that ended is asked for again",
            first == ["waiting", "waiting", "waiting"] && editor.imageStates == ["loaded", "loaded", "waiting"]
                && asked.contains("ended again") && asked.filter { $0 == "later" }.count == 1,
            "\(first) then \(editor.imageStates) asked \(asked)")

        let grid = view.subviews.compactMap { $0 as? GridView }.first
        let object = editor.blocks.first { $0.kind == "atom" && $0.gridCell != nil }.flatMap { grid?.labels[$0.key] }
        let cells = editor.blocks.filter { $0.gridCell != nil }.compactMap { grid?.labels[$0.key]?.frame }
        let apart = zip(cells, cells.dropFirst()).allSatisfy { $0.maxY <= $1.minY }
        check("a cell draws its paragraphs, its image once loaded and its list, one under the other",
            object?.object?.attachment.loaded != nil && cells.count == 3 && apart && cells[2].minX > cells[0].minX + 10
                && abs((object?.frame.height ?? 0) - 20) < 2,
            "frames \(cells) loaded \(object?.object?.attachment.loaded != nil)")
        if let key = object?.block?.key {
            editor.enterCell(key, offset: 0)
            let ringed = object?.object?.view.layer.borderWidth == 2 && editor.selection?.head == Point(block: key, offset: 1)
            editor.backspaceInCell()
            check("an image in a cell is selected with a ring, and Backspace removes it",
                ringed && !editor.blocks.contains { $0.key == key && $0.kind == "atom" }, "ringed \(ringed) \(String(describing: editor.selection))")
        }

        online = true
        reveal(editor.blocks.count - 1)
        view.contentOffset.y = 0
        view.layoutIfNeeded()
        later { [self] in
        check("an image that could not load is tried again when it scrolls back",
            editor.imageStates == ["loaded", "loaded", "loaded"], "\(editor.imageStates) asked \(asked)")

        PlumeEditor.clearImages()
        asked = []
        editor.load(doc: doc)
        view.layoutIfNeeded()
        check("cleared images are asked for again", editor.imageStates.allSatisfy { $0 == "waiting" }, "\(editor.imageStates)")
        later { [self] in

        editor.isEditable = false
        let before = editor.engine.document()
        view.layoutIfNeeded()
        if let marker = editor.blocks.first(where: { $0.containers.contains { $0.style.marker != nil } })?.containers.last { editor.toggle(container: marker.key) }
        check("a page opened to read is not changed by its checkboxes", editor.engine.document() == before)
        editor.isEditable = true
        done()
        }
        }
        }
    }

    // After what the main queue has: answers and loads arrive on it.
    private func later(_ next: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: next)
    }

    // Two views, each with its own replica of one hosted page: what one says the other is told, as the
    // app's relay does between a view and the page's document.
    private func sharedSteps() {
        let script = try! String(contentsOf: Bundle.main.url(forResource: "shared", withExtension: "js")!, encoding: .utf8)
        let maya = controller.install(lydie: true, doc: ["type": "doc", "content": [["type": "paragraph"]]])
        editor = maya
        let ben = PlumeEditor(engine: Engine(script: script, name: "PlumeHosted"))
        ben.textView.frame = CGRect(x: 0, y: 0, width: 300, height: 400)
        maya.use(Engine(script: script, name: "PlumeHosted"))
        var said: [SharedOutput] = []
        maya.engine.onShared = { said.append($0) }
        func user(_ name: String) -> [String: Any] { ["name": name, "color": "#AF52DE"] }
        func tell(_ other: PlumeEditor, _ output: SharedOutput) throws -> SharedOutput? {
            var last: SharedOutput?
            if !output.yjs.isEmpty {
                let json = String(data: try JSONSerialization.data(withJSONObject: output.yjs), encoding: .utf8)!
                last = try other.shared("applyUpdates", json)
            }
            for update in output.awareness { last = try other.shared("applyAwareness", update) }
            return last
        }
        func hear() throws {
            let heard = said
            said = []
            for output in heard { _ = try tell(ben, output) }
        }
        do {
            _ = try maya.openShared(["user": user("Maya"), "editable": true])
            maya.textView.becomeFirstResponder()
            maya.setFocused(true)
            maya.press("- Hello")
            maya.press("\nWorld")
            let state = try maya.engine.state(vector: "AA==")
            said = []
            let opened = try ben.openShared(["state": state, "user": user("Ben"), "editable": true])
            let same = maya.blocks.map(\.text) == ben.blocks.map(\.text) && maya.blocks.first?.text == "Hello"
            check("a hosted page opens in another view from its Yjs state", opened.editable && same, "\(ben.blocks.map(\.text)) \(opened.reason ?? "")")

            // Longer than what one undo takes back together.
            Thread.sleep(forTimeInterval: 0.6)
            maya.press("!")
            let atOnce = said.count == 1 && said[0].yjs.count == 1 && said[0].awareness.count == 1
            try hear()
            ben.textView.layoutIfNeeded()
            check("a keystroke is told at once, and shows in the other view with the caret and its name",
                atOnce && ben.blocks[1].text == "World!" && ben.blocks[1].decorations.contains { $0.group == "presence" && $0.attrs["name"]?.string == "Maya" }
                    && ben.mismatch() == nil,
                "at once \(atOnce) ben \(ben.blocks.map(\.text)) \(ben.blocks[1].decorations.map(\.group)) \(ben.mismatch() ?? "")")

            // Ben types above Maya's caret; her own undo leaves his text.
            var bens: [SharedOutput] = []
            ben.engine.onShared = { bens.append($0) }
            ben.caret(block: 0, offset: 0)
            ben.press("Oh. ")
            for output in bens { _ = try tell(maya, output) }
            let caret = maya.textView.selectedRange == NSRange(location: maya.start(1) + 6, length: 0)
            check("the other's typing arrives without moving the caret in its text, or being said back",
                maya.blocks[0].text == "Oh. Hello" && caret && maya.textView.isFirstResponder && said.allSatisfy { $0.yjs.isEmpty },
                "\(maya.blocks.map(\.text)) \(maya.textView.selectedRange) said \(said.map(\.yjs.count))")
            maya.command("undo")
            check("undo takes back this person's typing, not the other's",
                maya.blocks[0].text.hasPrefix("Oh. ") && maya.blocks[1].text != "World!", "\(maya.blocks.map(\.text))")
            maya.command("redo")

            // A block Maya selected stays selected whatever Ben does elsewhere or in it, and Backspace takes it whole.
            for (what, at) in [("another block", 0), ("the selected one", 1)] {
                let (keeper, chosen) = try selecting(maya, hear)
                bens = []
                ben.caret(block: at == 0 ? 0 : ben.blocks.count - 2, offset: 0)
                ben.press("z")
                for output in bens { _ = try tell(maya, output) }
                let stays = maya.selection?.blocks == true && maya.selection?.head.block == chosen
                maya.backspace()
                check("selected blocks stay so while the other types in \(what), and go whole",
                    stays && !maya.blocks.contains { $0.key == chosen } && maya.blocks.last?.key == keeper && maya.mismatch() == nil,
                    "stays \(stays) \(maya.blocks.map(\.text))")
                try hear()
            }
            // Ben deletes what Maya has selected.
            let (keeper, chosen) = try selecting(maya, hear)
            bens = []
            ben.caret(block: ben.blocks.count - 2, offset: 0)
            ben.deleteBlock()
            for output in bens { _ = try tell(maya, output) }
            let left = maya.selection
            check("a selected block the other deletes leaves a caret and selects nothing else",
                !maya.blocks.contains { $0.key == chosen } && maya.blocks.last?.key == keeper && left?.blocks != true && left?.anchor.json as NSDictionary? == left?.head.json as NSDictionary?,
                "\(maya.blocks.map(\.text)) \(String(describing: left))")
            try hear()

            // One update lost: the next says so, and the whole difference fills it.
            said = []
            maya.press("?")
            let lost = said
            said = []
            maya.caret(block: 0, offset: 0)
            maya.press("X")
            var gap = false
            for output in said { gap = try tell(ben, output)?.gap == true || gap }
            let missing = try maya.engine.state(vector: ben.engine.stateVector())
            let filled = try ben.shared("applyUpdates", "[\"\(missing)\"]")
            check("a lost update shows as a gap, which the difference between the two fills",
                !lost.isEmpty && gap && !filled.gap && ben.blocks.map(\.text) == maya.blocks.map(\.text),
                "gap \(gap) then \(filled.gap) \(ben.blocks.map(\.text)) \(maya.blocks.map(\.text))")

            // Access withdrawn: closed, and opened again to read.
            let last = try maya.closeShared()
            let shut = !maya.textView.isEditable && !last.awareness.isEmpty
            maya.syncSelection()
            var refuses = false
            do { _ = try maya.shared("tick") } catch { refuses = true }
            _ = try maya.openShared(["state": try ben.engine.state(vector: "AA=="), "user": user("Maya"), "editable": false])
            check("a page closed takes no input, and one opened to read stays so",
                shut && refuses && !maya.textView.isEditable && maya.blocks.map(\.text) == ben.blocks.map(\.text), "shut \(shut) refuses \(refuses)")
        } catch {
            check("a hosted page in two views", false, error.localizedDescription)
        }
    }

    // Two more lines at the end, and the first of them selected as a block. The keys of the last and the selected one.
    private func selecting(_ maya: PlumeEditor, _ hear: () throws -> Void) throws -> (String, String) {
        maya.caretAtEnd(of: maya.blocks.count - 1)
        maya.press("\nChosen")
        maya.press("\nKept")
        try hear()
        let (keeper, chosen) = (maya.blocks[maya.blocks.count - 1].key, maya.blocks[maya.blocks.count - 2].key)
        maya.send(["type": "select", "anchor": ["block": chosen, "offset": 0], "head": ["block": chosen, "offset": 0], "blocks": true])
        return (keeper, chosen)
    }

    // What HAND-TEST.md asks of a person, as far as a headless simulator reaches: an input method's
    // and autocorrection's calls (UITextInput, as the keyboard makes them, not the keyboard itself),
    // what VoiceOver is given, and the look under the simulator's appearance and text size (run
    // the self-test again after `simctl ui` changes them).
    private func deviceSteps() {
        let view = editor.textView
        timings["inputModes"] = UITextInputMode.activeInputModes.compactMap(\.primaryLanguage)
        guard let adapter = editor.blocks.firstIndex(where: { $0.text == "Adapter" && $0.gridCell != nil }),
            let grid = view.subviews.compactMap({ $0 as? GridView }).first(where: { $0.labels[editor.blocks[adapter].key] != nil })
        else { return check("a grid for the device steps", false, "no Adapter cell drawn") }
        let key = editor.blocks[adapter].key

        // Japanese: the input method marks the reading, then replaces it with the chosen word.
        editor.enterCell(key)
        guard let cell = editor.activeCellView() else { return check("the cell editor for the device steps", false) }
        cell.setMarkedText("にほん", selectedRange: NSRange(location: 3, length: 0))
        let marking = editor.isComposing
        cell.setMarkedText("日本", selectedRange: NSRange(location: 2, length: 0))
        cell.unmarkText()
        let composed = editor.blocks.firstIndex { $0.key == key }.map { editor.blocks[$0].text } ?? ""
        check("a Japanese composition in a cell ends in the cell once",
            composed == "Adapter日本" && !editor.isComposing && cell.text == "Adapter日本",
            "block \(composed) cell \(cell.text ?? "") marking \(marking)")

        // Autocorrection replaces the word before the caret through UITextInput.
        if let end = cell.position(from: cell.beginningOfDocument, offset: 7), let range = cell.textRange(from: cell.beginningOfDocument, to: end) {
            cell.replace(range, withText: "Adaptor")
        }
        let corrected = editor.blocks.firstIndex { $0.key == key }.map { editor.blocks[$0].text } ?? ""
        check("autocorrection's replacement in a cell reaches the engine", corrected == "Adaptor日本", "block \(corrected)")

        editor.caret(block: 0, offset: 0)
        let paragraph = editor.blocks.firstIndex { $0.kind == "text" && $0.containers.isEmpty && $0.length > 4 } ?? 0
        editor.caretAtEnd(of: paragraph)
        editor.press(" teh")
        let at = editor.start(paragraph) + editor.blocks[paragraph].length - 3
        if let from = view.position(from: view.beginningOfDocument, offset: at), let to = view.position(from: from, offset: 3),
            let range = view.textRange(from: from, to: to)
        {
            view.replace(range, withText: "the")
        }
        editor.flush()
        check("autocorrection's replacement in a paragraph reaches the engine",
            editor.blocks[paragraph].text.hasSuffix(" the"), editor.blocks[paragraph].text)

        // What VoiceOver reads of a table: each cell's text.
        for _ in 0..<2 { view.layoutIfNeeded() }
        let readable = grid.labels.values.filter { !$0.isHidden }.allSatisfy { $0.isAccessibilityElement && $0.accessibilityLabel == $0.block?.text }
        check("VoiceOver is given each cell's text", readable && !grid.labels.isEmpty)

        // The look under this run's appearance and text size.
        let separator = UIColor.separator.resolvedColor(with: grid.traitCollection).cgColor
        let borders = grid.subviews.filter { $0.layer.borderWidth > 0 }
        let body = UIFont.preferredFont(forTextStyle: .body, compatibleWith: view.traitCollection).pointSize
        timings["deviceLook"] = [
            "appearance": view.traitCollection.userInterfaceStyle == .dark ? "dark" : "light",
            "contrast": view.traitCollection.accessibilityContrast == .high ? "high" : "normal",
            "size": view.traitCollection.preferredContentSizeCategory.rawValue,
            "bodyPoints": editor.styles.body.pointSize, "systemBodyPoints": body,
        ] as [String: Any]
        check("table borders take this appearance's separator colour, and text follows Dynamic Type",
            !borders.isEmpty && borders.allSatisfy { $0.layer.borderColor == separator }
                && abs(editor.styles.body.pointSize - body) < body * 0.25,
            "borders \(borders.count) body \(editor.styles.body.pointSize) system \(body)")
    }

    // Copy puts text, HTML and the fragment on the pasteboard; paste takes the fragment back while
    // it is there, then HTML.
    private func clipboardSteps() {
        guard let board = UIPasteboard(name: UIPasteboard.Name("co.lydie.plume.selftest"), create: true) else { return }
        guard let item = editor.blocks.firstIndex(where: { $0.text == "Bold item with a link" }) else {
            return check("copy keeps a list item's formatting", false, "no item")
        }
        // The item itself, as its handle selects it: a selection inside its text copies text.
        editor.selectBlocks(item, item)
        editor.copy(cut: false, to: board)
        let html = board.data(forPasteboardType: "public.html").flatMap { String(data: $0, encoding: .utf8) } ?? ""
        let last = editor.blocks.count - 1
        editor.caretAtEnd(of: last)
        editor.press("\n")
        editor.pasteFromPasteboard(board)
        let copies = editor.blocks.indices.filter { editor.blocks[$0].text == "Bold item with a link" }
        let pasted = copies.last.map { editor.blocks[$0] }
        let marks = Set(pasted?.runs.flatMap { $0.marks.map(\.type) } ?? [])
        check("copy puts HTML on the pasteboard, and pasting the copy keeps the list item, bold and link",
            html.contains("Bold") && html.contains("href") && (board.string?.contains("Bold item with a link") ?? false) && copies.count == 2
                && pasted?.containers.contains { $0.type == "listItem" } == true && marks.isSuperset(of: ["bold", "link"]),
            "html \(html.prefix(120)) text \(board.string ?? "nil") copies \(copies.count) marks \(marks) containers \(pasted?.containers.map(\.type) ?? [])")

        board.setItems([[
            "public.html": "<meta charset=\"utf-8\"><p>From <b>Notes</b></p><ul><li>one</li><li>two</li></ul>",
            "public.utf8-plain-text": "From Notes\none\ntwo",
        ]])
        editor.caretAtEnd(of: editor.blocks.count - 1)
        editor.press("\n")
        editor.pasteFromPasteboard(board)
        let from = editor.blocks.firstIndex { $0.text == "From Notes" }
        let bold = from.map { editor.blocks[$0].runs.contains { $0.from == 5 && $0.to == 10 && $0.marks.contains { $0.type == "bold" } } } ?? false
        let items = editor.blocks.filter { ["one", "two"].contains($0.text) && $0.containers.contains { $0.type == "listItem" } }
        check("HTML from another app pastes as its paragraphs, marks and list",
            bold && items.count == 2, "\(editor.blocks.suffix(4).map { "\($0.type):\($0.text)" })")
        UIPasteboard.remove(withName: board.name)
    }

    private func long() -> [String: Any] {
        let view = editor.textView
        var timings: [String: Any] = [
            "blocks": editor.blocks.count, "openEngineMs": editor.openEngineMs, "openViewMs": editor.openViewMs,
        ]

        var start = CFAbsoluteTimeGetCurrent()
        view.layoutIfNeeded()
        timings["firstLayoutMs"] = (CFAbsoluteTimeGetCurrent() - start) * 1000

        let middle = editor.blocks.count / 2
        let index = (middle..<editor.blocks.count).first { editor.blocks[$0].type == "paragraph" && editor.blocks[$0].containers.isEmpty } ?? middle
        start = CFAbsoluteTimeGetCurrent()
        editor.caret(block: index, offset: 10)
        // TextKit's estimates move as it lays out: scroll until the caret is on screen.
        for _ in 0..<4 {
            view.scrollRangeToVisible(view.selectedRange)
            view.layoutIfNeeded()
        }
        timings["jumpToMiddleMs"] = (CFAbsoluteTimeGetCurrent() - start) * 1000

        var keystrokes: [Double] = []
        var laidOut: [Double] = []
        var dispatches: [Double] = []
        for letter in "The quick brown fox jumps over the lazy dog." {
            let began = CFAbsoluteTimeGetCurrent()
            editor.press(String(letter))
            keystrokes.append((CFAbsoluteTimeGetCurrent() - began) * 1000)
            view.layoutIfNeeded()
            laidOut.append((CFAbsoluteTimeGetCurrent() - began) * 1000)
            dispatches.append(editor.engine.lastDispatch)
        }
        timings["keystrokeMs"] = summary(keystrokes)
        timings["gridsOnScreen"] = Double(view.subviews.filter { $0 is GridView }.count)
        timings["keystrokeWithLayoutMs"] = summary(laidOut)
        timings["keystrokeEngineMs"] = summary(dispatches)

        var splits: [Double] = []
        var splitsLaidOut: [Double] = []
        var splitEngine: [Double] = []
        for _ in 0..<10 {
            let began = CFAbsoluteTimeGetCurrent()
            editor.press("\n")
            splits.append((CFAbsoluteTimeGetCurrent() - began) * 1000)
            splitEngine.append(editor.engine.lastDispatch)
            view.layoutIfNeeded()
            splitsLaidOut.append((CFAbsoluteTimeGetCurrent() - began) * 1000)
            editor.backspace()
            view.layoutIfNeeded()
        }
        timings["returnMs"] = summary(splits)
        timings["returnWithLayoutMs"] = summary(splitsLaidOut)
        timings["returnEngineMs"] = summary(splitEngine)
        timings["decorationPasses"] = editor.decorationPasses

        // Typing in a grid cell in the middle, and Tab to the next cell.
        let tables = editor.blocks.indices.filter { editor.blocks[$0].gridCell != nil }
        timings["gridCells"] = tables.count
        let cellIndex = tables.first { $0 > middle && editor.blocks[$0].text.hasPrefix("Engine") }
        var cellKeys: [Double] = []
        var tabs: [Double] = []
        var tabKeys: [Double] = []
        var tabEngine: [Double] = []
        if let cellIndex {
            let key = editor.blocks[cellIndex].key
            editor.enterCell(key)
            for letter in " typed in a cell" {
                let began = CFAbsoluteTimeGetCurrent()
                editor.pressInCell(String(letter))
                view.layoutIfNeeded()
                cellKeys.append((CFAbsoluteTimeGetCurrent() - began) * 1000)
            }
            for _ in 0..<4 {
                let began = CFAbsoluteTimeGetCurrent()
                editor.keyInCell("Tab")
                tabKeys.append((CFAbsoluteTimeGetCurrent() - began) * 1000)
                tabEngine.append(editor.engine.lastDispatch)
                view.layoutIfNeeded()
                tabs.append((CFAbsoluteTimeGetCurrent() - began) * 1000)
            }
            timings["cellKeystrokeWithLayoutMs"] = summary(cellKeys)
            timings["cellTabWithLayoutMs"] = summary(tabs)
            timings["cellTabMs"] = summary(tabKeys)
            timings["cellTabEngineMs"] = summary(tabEngine)
        }
        let typedInCell = cellIndex.map { editor.blocks[$0].text.hasSuffix("typed in a cell") } ?? false
        check("typing in the middle of a long document, and in a table cell there, stays in step",
            tables.isEmpty || (typedInCell && tabs.count == 4), "cells \(tables.count) typed \(typedInCell)")
        crossings(&timings)
        opening(&timings)
        return timings
    }

    // The same page shown whole, and in steps: until the first screen is there, and the longest turn after.
    private func opening(_ timings: inout [String: Any]) {
        let arguments = ProcessInfo.processInfo.arguments
        let size = arguments.firstIndex(of: "-blocks").flatMap { Int(arguments[$0 + 1]) } ?? 5000
        let json = String(data: try! JSONSerialization.data(withJSONObject: Sample.long(blocks: size)), encoding: .utf8)!
        for (name, steps) in [("openWhole", false), ("openSteps", true)] {
            editor = controller.install(lydie: true, doc: ["type": "doc", "content": [["type": "paragraph"]]])
            editor.opensInSteps = steps
            let start = CFAbsoluteTimeGetCurrent()
            editor.load(json: json)
            editor.textView.layoutIfNeeded()
            timings["\(name)FirstMs"] = (CFAbsoluteTimeGetCurrent() - start) * 1000
            timings["\(name)EngineMs"] = editor.openEngineMs
            var longest = 0.0
            while !editor.isWhole {
                let turn = CFAbsoluteTimeGetCurrent()
                RunLoop.main.run(mode: .default, before: Date())
                longest = max(longest, (CFAbsoluteTimeGetCurrent() - turn) * 1000)
            }
            timings["\(name)LongestTurnMs"] = longest
            timings["\(name)AllMs"] = (CFAbsoluteTimeGetCurrent() - start) * 1000
        }
        check("a long page opened in steps is the page", editor.blocks.count > size, "\(editor.blocks.count)")
    }

    // What leaves the view for a save (a page of this phone) and for a keystroke (a hosted page), beside
    // the whole page.
    private func crossings(_ timings: inout [String: Any]) {
        func timed(_ run: () -> String?) -> (ms: Double, bytes: Int) {
            let start = CFAbsoluteTimeGetCurrent()
            let text = run()
            return ((CFAbsoluteTimeGetCurrent() - start) * 1000, text?.utf8.count ?? -1)
        }
        func save(_ name: String, in index: Int) -> (part: Int, whole: Int) {
            _ = editor.engine.changes()
            var part: [Double] = []
            var bytes = 0
            for _ in 0..<5 {
                editor.caretAtEnd(of: index)
                editor.press("x")
                let one = timed(editor.engine.changes)
                part.append(one.ms)
                bytes = max(bytes, one.bytes)
            }
            let whole = timed(editor.engine.document)
            timings["\(name)ChangesMs"] = summary(part)
            timings["\(name)ChangesBytes"] = bytes
            timings["\(name)DocumentMs"] = whole.ms
            timings["\(name)DocumentBytes"] = whole.bytes
            return (bytes, whole.bytes)
        }
        let middle = editor.blocks.count / 2
        let plain = (middle..<editor.blocks.count).first { editor.blocks[$0].type == "paragraph" && editor.blocks[$0].containers.isEmpty } ?? middle
        let page = save("save", in: plain)
        check("a save takes the changed block out of a long page, not the page", page.part > 0 && page.part < 1_000 && page.whole > 100_000, "\(page)")

        // The most a save can be: a page that is one list is one top-level block.
        let items: [[String: Any]] = (0..<2_000).map {
            ["type": "listItem", "content": [["type": "paragraph", "content": [["type": "text", "text": "Item \($0) of a long list"]]]]]
        }
        editor = controller.install(lydie: true, doc: ["type": "doc", "content": [["type": "bulletList", "content": items]]])
        _ = save("listSave", in: 1_000)

        let script = try! String(contentsOf: Bundle.main.url(forResource: "shared", withExtension: "js")!, encoding: .utf8)
        editor = controller.install(lydie: true, doc: ["type": "doc", "content": [["type": "paragraph"]]])
        editor.use(Engine(script: script, name: "PlumeHosted"))
        var said: [SharedOutput] = []
        editor.engine.onShared = { said.append($0) }
        do {
            _ = try editor.openShared(["user": ["name": "Maya", "color": "#AF52DE"], "editable": true])
            editor.paste((0..<3_000).map { "Paragraph \($0) of a hosted page that is long enough." }.joined(separator: "\n\n"))
            let state = try editor.engine.state(vector: "AA==")
            let vector = try editor.engine.stateVector()
            editor.caretAtEnd(of: 1_500)
            said = []
            var keys: [Double] = []
            for letter in " typed here" { keys.append(timed { editor.press(String(letter)); return nil }.ms) }
            let sent = said.map { ($0.yjs + $0.awareness).reduce(0) { $0 + $1.utf8.count } }
            timings["hostedBlocks"] = editor.blocks.count
            timings["hostedKeystrokeMs"] = summary(keys)
            timings["hostedKeystrokeBytes"] = sent.max() ?? 0
            timings["hostedFlushBytes"] = try editor.engine.state(vector: vector).utf8.count
            timings["hostedPageBytes"] = state.utf8.count
            check("a key on a long hosted page sends that key, not the page",
                sent.count == 11 && sent.allSatisfy { $0 > 0 && $0 < 1_000 } && state.utf8.count > 100_000, "\(sent) of \(state.utf8.count)")
        } catch {
            check("a long hosted page", false, error.localizedDescription)
        }
    }

    private func summary(_ values: [Double]) -> [String: Double] {
        let sorted = values.sorted()
        return [
            "median": sorted[sorted.count / 2],
            "p95": sorted[min(sorted.count - 1, Int(Double(sorted.count) * 0.95))],
            "max": sorted.last ?? 0,
        ]
    }
}

extension CGRect {
    var center: CGPoint { CGPoint(x: midX, y: midY) }
}

extension UIView {
    func descendants<T: UIView>(_ type: T.Type) -> [T] {
        subviews.flatMap { (($0 as? T).map { [$0] } ?? []) + $0.descendants(type) }
    }
}

extension NSTextStorage {
    func attachments() -> [PlumeAttachment] {
        var found: [PlumeAttachment] = []
        enumerateAttribute(.attachment, in: NSRange(location: 0, length: length)) { value, _, _ in
            if let attachment = value as? PlumeAttachment { found.append(attachment) }
        }
        return found
    }
}

import UIKit

// What UITests/KeyboardTests.swift types into with the simulator's real keyboard:
// -keyboard plain (a UITextView), page (the editor), cell (a table's first cell), head (a long page
// with a head over its top and a bar over its bottom, as the app has them), lines (paragraphs, an item
// and a divider), after (the line after a table) or wide (a table wider than the page).
// One label says what the view holds, for the test to read; another every call and edit UIKit made
// on the plain view.
final class KeyboardViewController: UIViewController {
    private let state = UILabel()
    private let trace = UILabel()
    private var editor: PlumeEditor?
    private var plain: TracingTextView?
    private var mode: String?

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard mode != "head", let text = plain ?? editor?.textView else { return }
        // Clear of the keyboard when the screen lies down too.
        let isLow = view.bounds.height < 500
        text.frame = CGRect(x: 0, y: isLow ? 60 : 120, width: view.bounds.width, height: isLow ? 110 : 300)
        state.frame.origin.y = isLow ? 8 : 60
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let arguments = ProcessInfo.processInfo.arguments
        mode = arguments.firstIndex(of: "-keyboard").flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
        let text: UITextView
        if mode == "plain" || mode == "plainlines" {
            let view = TracingTextView(usingTextLayoutManager: true)
            view.font = .preferredFont(forTextStyle: .body)
            if mode == "plainlines" { view.text = "First words here\nSecond words here\nItem words\nLast words" }
            plain = view
            text = view
        } else {
            let script = try! String(contentsOf: Bundle.main.url(forResource: "lydie", withExtension: "js")!, encoding: .utf8)
            let editor = PlumeEditor(engine: Engine(script: script))
            let paragraph: [String: Any] = ["type": "paragraph"]
            let cell: [String: Any] = ["type": "tableCell", "content": [paragraph]]
            let table: [String: Any] = ["type": "table", "content": [["type": "tableRow", "content": [cell, cell]]]]
            let line = { (text: String) -> [String: Any] in ["type": "paragraph", "content": [["type": "text", "text": text]]] }
            let named = { (names: [String]) -> [String: Any] in
                ["type": "table", "content": [["type": "tableRow", "content": names.map { ["type": "tableCell", "content": [line($0)]] }]]]
            }
            let pages: [String: [[String: Any]]] = [
                "lines": [
                    line("First words here"), line("Second words here"),
                    ["type": "bulletList", "content": [["type": "listItem", "content": [line("Item words")]]]],
                    ["type": "horizontalRule"], line("Last words"),
                ],
                "after": [named(["Qwobblet", "Qwobbler"]), paragraph],
                "wide": [named((1...6).map { "Column \($0) with words" }), paragraph],
            ]
            let lines: [[String: Any]] = (1...80).map { ["type": "paragraph", "content": [["type": "text", "text": "Line \($0)"]]] }
            editor.load(doc: ["type": "doc", "content": mode.flatMap { pages[$0] } ?? (mode == "head" ? lines : mode == "cell" ? [table, paragraph] : [paragraph])])
            self.editor = editor
            text = editor.textView
        }
        state.accessibilityIdentifier = "state"
        state.font = .systemFont(ofSize: 11)
        state.numberOfLines = 3
        state.frame = CGRect(x: 16, y: 60, width: 360, height: 50)
        text.frame = CGRect(x: 0, y: 120, width: view.bounds.width, height: 300)
        trace.accessibilityIdentifier = "trace"
        trace.font = .systemFont(ofSize: 4)
        trace.frame = CGRect(x: 16, y: 108, width: 360, height: 8)
        view.addSubview(state)
        view.addSubview(trace)
        view.addSubview(text)
        if mode == "head", let editor { addHead(over: text, of: editor) }
        Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in self?.report() }
    }

    private var presses = 0

    // The head as React Native puts it: beside the text view, moved up as the text scrolls.
    private func addHead(over text: UITextView, of editor: PlumeEditor) {
        let area = UIView(frame: text.frame)
        area.clipsToBounds = true
        view.addSubview(area)
        text.frame = area.bounds
        area.addSubview(text)
        let head = UIView(frame: CGRect(x: 0, y: 0, width: area.bounds.width, height: 140))
        head.backgroundColor = .secondarySystemBackground
        head.accessibilityIdentifier = "head"
        head.isAccessibilityElement = false
        let button = UIButton(type: .system, primaryAction: UIAction(title: "Property") { [weak self] _ in self?.presses += 1 })
        button.frame = CGRect(x: 0, y: 80, width: area.bounds.width, height: 60)
        head.addSubview(button)
        area.addSubview(head)
        let bar = UIButton(type: .system, primaryAction: UIAction(title: "Bar") { _ in })
        bar.frame = CGRect(x: 0, y: 250, width: area.bounds.width, height: 50)
        bar.backgroundColor = .tertiarySystemBackground
        area.addSubview(bar)
        editor.setInsets(top: 148, bottom: 60)
        editor.onScroll = { offset in head.transform = CGAffineTransform(translationX: 0, y: -offset) }
        editor.scrolls(from: area, isHead: { $0.isDescendant(of: head) })
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if let plain { plain.becomeFirstResponder() }
        guard let editor else { return }
        editor.textView.layoutIfNeeded()
        if presses == 0, editor.blocks.count > 50 { return }
        editor.textView.becomeFirstResponder()
        guard let cell = editor.blocks.first(where: { $0.gridCell != nil }) else { return }
        if mode == "after" { editor.caret(block: editor.blocks.count - 1, offset: 0) } else { editor.enterCell(cell.key) }
    }

    // text, caret as the view has it, caret as the engine has it, what is wrong; and block types.
    private func report() {
        var held: [String: Any] = [:]
        if let plain {
            let ends = plain.selectedTextRange.map { selected in
                [selected.start, selected.end].map { plain.convert(plain.caretRect(for: $0), to: nil) }
            } ?? []
            held = [
                "text": plain.text ?? "", "caret": plain.selectedRange.location, "length": plain.selectedRange.length,
                "selected": (plain.text as NSString).substring(with: plain.selectedRange), "ends": ends.flatMap { [Int($0.midX), Int($0.minY), Int($0.maxY)] },
            ]
        } else if let editor {
            let cell = editor.activeCellView()
            let engine = editor.engine.snapshot().selection
            let index = engine.flatMap { editor.blockIndex($0.head.block) } ?? 0
            let start = cell == nil ? editor.start(index) : 0
            let range = (cell ?? editor.textView).selectedRange
            let page = editor.textView
            let ends = page.selectedTextRange.map { selected in
                [selected.start, selected.end].map { page.convert(page.caretRect(for: $0), to: nil) }
            } ?? []
            let caret = (cell ?? page).selectedTextRange.map { (cell ?? page).convert((cell ?? page).caretRect(for: $0.end), to: nil) } ?? .zero
            let agrees = engine.map { engine in
                cell != nil || Set([editor.textOffset(engine.anchor), editor.textOffset(engine.head)])
                    == Set([page.selectedRange.location, NSMaxRange(page.selectedRange)])
            } ?? false
            held = [
                "text": editor.blocks[index].text, "caret": range.location - start, "length": range.length,
                "scrolled": Int(editor.textView.contentOffset.y), "presses": presses,
                "engine": engine?.head.offset ?? -1, "mismatch": editor.mismatch() ?? "",
                "selected": (page.textStorage.string as NSString).substring(with: page.selectedRange), "agrees": agrees,
                "ends": ends.flatMap { [Int($0.midX), Int($0.minY), Int($0.maxY)] },
                "caretAt": [Int(caret.midX), Int(caret.minY), Int(caret.maxY)],
                "marks": editor.format?.marks ?? [], "texts": editor.blocks.map(\.text), "cells": engine?.cells ?? false,
                "gridX": Int(page.subviews.compactMap { $0 as? GridView }.first?.contentOffset.x ?? 0),
                "blocks": editor.blocks.map { ($0.containers.map(\.type) + [$0.type]).joined(separator: "/") },
            ]
        }
        let json = (try? JSONSerialization.data(withJSONObject: held, options: .sortedKeys)).flatMap { String(data: $0, encoding: .utf8) }
        if state.text != json { state.text = json }
        if let lines = plain?.lines.joined(separator: "\n"), !lines.isEmpty, trace.text != lines { trace.text = lines }
    }
}

final class TracingTextView: UITextView, UITextViewDelegate, NSTextStorageDelegate {
    // Lazy: property initialisers do not run for this initialiser (README).
    private(set) lazy var lines: [String] = []
    private lazy var turn = 0

    override func didMoveToWindow() {
        super.didMoveToWindow()
        delegate = self
        textStorage.delegate = self
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, 0) { [weak self] _, _ in self?.turn += 1 }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
    }

    private func log(_ line: String) {
        lines.append("turn \(turn)  \(line)  caret \(selectedRange.location)+\(selectedRange.length)")
    }

    private func offsets(_ range: UITextRange) -> String {
        "\(offset(from: beginningOfDocument, to: range.start))..<\(offset(from: beginningOfDocument, to: range.end))"
    }

    override func insertText(_ text: String) { log("insertText \(text.debugDescription)"); super.insertText(text) }
    override func deleteBackward() { log("deleteBackward"); super.deleteBackward() }
    override func replace(_ range: UITextRange, withText text: String) {
        log("replace \(offsets(range)) with \(text.debugDescription)")
        super.replace(range, withText: text)
    }
    override func setMarkedText(_ text: String?, selectedRange: NSRange) {
        log("setMarkedText \(text.debugDescription) \(selectedRange)")
        super.setMarkedText(text, selectedRange: selectedRange)
    }

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        log("  shouldChange \(range.location)+\(range.length) \(text.debugDescription)")
        return true
    }
    func textViewDidChange(_ textView: UITextView) { log("  didChange") }
    func textViewDidChangeSelection(_ textView: UITextView) { log("  didChangeSelection") }
    func textStorage(
        _ storage: NSTextStorage, didProcessEditing mask: NSTextStorage.EditActions, range: NSRange, changeInLength delta: Int
    ) {
        guard mask.contains(.editedCharacters) else { return }
        log("  storage \(range.location)+\(range.length - delta) -> \(storage.attributedSubstring(from: range).string.debugDescription)")
    }
}

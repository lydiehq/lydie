import UIKit

// Drives the real text view the way the keyboard does and writes what happened to
// Documents/selftest.json. Started with the launch argument -selftest.
final class SelfTest {
    private let editor: PlumeEditor
    private var steps: [[String: Any]] = []

    init(editor: PlumeEditor) {
        self.editor = editor
    }

    private func check(_ name: String, _ passed: Bool, _ detail: String = "") {
        let mismatch = editor.mismatch()
        steps.append([
            "name": name, "ok": passed && mismatch == nil, "detail": detail, "mismatch": mismatch ?? NSNull(),
        ])
    }

    private func texts() -> [String] { editor.blocks.map(\.text) }
    private func containers(_ index: Int) -> [String] { editor.blocks[index].containers.map(\.type) }

    func run() {
        let view = editor.textView
        view.becomeFirstResponder()
        var timings: [String: Any] = [:]

        if ProcessInfo.processInfo.arguments.contains("-long") {
            timings = long()
        } else {
            behaviour()
        }

        let result: [String: Any] = [
            "steps": steps,
            "passed": steps.allSatisfy { $0["ok"] as? Bool == true },
            "timings": timings,
            "edits": editor.edits, "quietEdits": editor.quietEdits, "resyncs": editor.resyncs,
            "textKit2": view.textLayoutManager != nil,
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
        view.scrollRangeToVisible(view.selectedRange)
        view.layoutIfNeeded()
        timings["jumpToMiddleMs"] = (CFAbsoluteTimeGetCurrent() - start) * 1000

        var keystrokes: [Double] = []
        var dispatches: [Double] = []
        for letter in "The quick brown fox jumps over the lazy dog." {
            let began = CFAbsoluteTimeGetCurrent()
            editor.press(String(letter))
            keystrokes.append((CFAbsoluteTimeGetCurrent() - began) * 1000)
            dispatches.append(editor.engine.lastDispatch)
        }
        timings["keystrokeMs"] = summary(keystrokes)
        timings["keystrokeEngineMs"] = summary(dispatches)

        var splits: [Double] = []
        for _ in 0..<10 {
            let began = CFAbsoluteTimeGetCurrent()
            editor.press("\n")
            splits.append((CFAbsoluteTimeGetCurrent() - began) * 1000)
            editor.backspace()
        }
        timings["returnMs"] = summary(splits)
        check("typing in the middle of a long document stays in step", true)
        return timings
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

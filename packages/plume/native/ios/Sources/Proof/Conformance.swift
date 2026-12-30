import UIKit

// Replays the engine's conformance recordings (packages/plume/conformance, copied into the app by
// build.sh) against this adapter, as their README says a harness should: typing through the text
// view, keys through the hardware-key path, taps through the tap handlers, pastes through the
// pasteboard, and after each step compares what the adapter holds and shows with what the
// recording expects. Started with -conformance (-only <part of a file name> for some).
final class Conformance {
    // Recordings this adapter does not honour yet, by file name, and why. A listed recording that
    // passes is reported, so the list cannot go stale.
    static let expectedToDiffer: [String: String] = [:]

    private let controller: EditorViewController
    private var editor: PlumeEditor!
    private var results: [[String: Any]] = []
    private let pasteboard = UIPasteboard(name: UIPasteboard.Name("co.lydie.plume.conformance"), create: true)!

    // Ordinals both ways, as the README builds them.
    private var toKey: [String: String] = [:]
    private var toOrdinal: [String: String] = [:]
    // The last expectation of each block, by ordinal: later steps name it by id alone.
    private var expected: [String: [String: Any]] = [:]
    // The engine's request ids and the recording's ("page1", ...), both ways.
    private var pageToId: [String: String] = [:]
    private var idToPage: [String: String] = [:]
    // A key the adapter left to the platform answers `handled: false`, though no update said so.
    private var handled: Bool?
    // The intents the adapter sent during the step.
    private var sent: [String] = []

    init(controller: EditorViewController) {
        self.controller = controller
    }

    func run(only: String?) {
        UIView.setAnimationsEnabled(false)
        let folder = Bundle.main.bundleURL.appendingPathComponent("conformance")
        let files = ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension == "json" && (only == nil || $0.lastPathComponent.contains(only!)) }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        for file in files { results.append(replay(file)) }
        UIPasteboard.remove(withName: pasteboard.name)
        finish()
    }

    private func finish() {
        let failed = results.filter { $0["result"] as? String == "fail" }
        let summary: [String: Any] = [
            "recordings": results.count,
            "passed": results.filter { $0["result"] as? String == "pass" }.count,
            "expectedToDiffer": results.filter { $0["result"] as? String == "differs as expected" }.count,
            "failed": failed.count,
        ]
        // The self-test's shape, so build.sh and its readers take it as they are.
        let result: [String: Any] = [
            "steps": results.map { recording in
                [
                    "name": recording["file"] ?? "",
                    "ok": recording["result"] as? String != "fail",
                    "detail": [recording["result"] ?? "", recording["difference"] ?? ""].compactMap { $0 as? String }
                        .filter { !$0.isEmpty }.joined(separator: ": "),
                    "mismatch": NSNull(),
                ] as [String: Any]
            },
            "passed": failed.isEmpty,
            "conformance": summary,
            "recordings": results,
            "timings": [:] as [String: Any],
        ]
        let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("selftest.json")
        try? JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]).write(to: url)
        NSLog("plume selftest written to %@", url.path)
    }

    // MARK: One recording

    private func replay(_ file: URL) -> [String: Any] {
        let name = file.lastPathComponent
        var outcome: [String: Any] = ["file": name]
        guard let data = try? Data(contentsOf: file),
            let recording = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let start = recording["start"] as? [String: Any], let steps = recording["steps"] as? [[String: Any]]
        else {
            outcome["result"] = "fail"
            outcome["difference"] = "the recording could not be read"
            return outcome
        }
        let preset = recording["preset"] as? [String: Any] ?? [:]
        let schema = recording["schema"] as? String ?? ""
        let bundle = schema == "standard" ? "plume" : "\(schema)-\(preset["tables"] as? String ?? "object")"
        outcome["bundle"] = bundle
        outcome["steps"] = steps.count

        toKey = [:]
        toOrdinal = [:]
        expected = [:]
        pageToId = [:]
        idToPage = [:]
        editor = controller.install(lydie: bundle != "plume", doc: recording["doc"] as? [String: Any] ?? [:], bundle: bundle, placeholder: (recording["open"] as? [String: Any])?["placeholder"] as? String)
        editor.onRequest = nil
        editor.onOpenLink = nil
        editor.engine.onDispatch = { [weak self] json in self?.sent.append(json) }
        editor.textView.becomeFirstResponder()
        editor.textView.layoutIfNeeded()

        var difference: String?
        learn()
        handled = nil
        if let found = compare(start, start: true) { difference = "start: \(found)" }
        if difference == nil {
            for (number, step) in steps.enumerated() {
                editor.requests = []
                handled = nil
                sent = []
                perform(step)
                // Selecting what is selected already sends nothing: there is no answer to compare.
                if handled == nil, sent.isEmpty, (step["intent"] as? [String: Any])?["type"] as? String == "select" { handled = true }
                // What the adapter left for the main queue (UIKit's own follow-ups) runs before comparing.
                RunLoop.main.run(until: Date().addingTimeInterval(0.01))
                editor.textView.layoutIfNeeded()
                learn()
                if let found = compare(step["expect"] as? [String: Any] ?? [:], start: false) {
                    difference = "step \(number + 1) (\(describe(step))): \(found)"
                    outcome["state"] = state()
                    break
                }
            }
        }
        if let failure = editor.engine.failure, difference == nil { difference = "the engine threw: \(failure)" }

        let reason = Self.expectedToDiffer[name]
        switch (difference, reason) {
        case (nil, nil): outcome["result"] = "pass"
        case (nil, let reason?):
            outcome["result"] = "fail"
            outcome["difference"] = "listed as expected to differ (\(reason)) but passes: take it off the list"
        case (let found?, nil):
            outcome["result"] = "fail"
            outcome["difference"] = found
        case (let found?, let reason?):
            outcome["result"] = "differs as expected"
            outcome["difference"] = found
            outcome["reason"] = reason
        }
        return outcome
    }

    // Where the view was when a step went wrong.
    private func state() -> String {
        let update = editor.lastUpdate
        let cell = editor.activeCellView().map { "cell editor on \(toOrdinal[$0.key] ?? $0.key) range \($0.selectedRange)" } ?? "no cell editor"
        var sentNow = sent.map { json in
            var text = json
            for (key, ordinal) in toOrdinal { text = text.replacingOccurrences(of: "\"\(key)\"", with: ordinal) }
            return text
        }
        if sentNow.count > 6 { sentNow = Array(sentNow.prefix(6)) + ["…"] }
        return "sent \(sentNow.joined(separator: " ")); \(cell); text view range \(editor.textView.selectedRange) first responder \(editor.textView.isFirstResponder); "
            + "last update handled \(update?.handled ?? false) patches \(update?.patches.map(\.type) ?? []) reset \(update?.reset != nil); "
            + "blocks \(editor.blocks.map { "\(toOrdinal[$0.key] ?? "?"):\($0.text.debugDescription)" }.joined(separator: " "))"
    }

    private func describe(_ step: [String: Any]) -> String {
        let kind = step["do"] as? String ?? "?"
        switch kind {
        case "type", "compose": return "\(kind) \"\(step["text"] as? String ?? "")\""
        case "intent":
            let intent = step["intent"] as? [String: Any] ?? [:]
            let type = intent["type"] as? String ?? "?"
            if let key = intent["key"] as? String, type == "key" { return "key \(key)" }
            if let name = intent["name"] as? String { return "\(type) \(name)" }
            return type
        default: return kind
        }
    }

    // MARK: Keys and ordinals

    private func learn() {
        for block in editor.blocks {
            for container in block.containers { note(container.key) }
            note(block.key)
        }
    }

    private func note(_ key: String) {
        guard toOrdinal[key] == nil else { return }
        let ordinal = "k\(toOrdinal.count + 1)"
        toOrdinal[key] = ordinal
        toKey[ordinal] = key
    }

    private func key(_ ordinal: String) -> String { toKey[ordinal] ?? "missing-\(ordinal)" }

    private func point(_ value: Any?) -> Point? {
        guard let object = value as? [String: Any], let block = object["block"] as? String else { return nil }
        return Point(block: key(block), offset: object["offset"] as? Int ?? 0)
    }

    private func mapped(_ value: Any?) -> Any? {
        guard var object = value as? [String: Any] else { return value }
        if let block = object["block"] as? String { object["block"] = key(block) }
        return object
    }

    // The adapter's name for a recorded key, as a Mac-style hardware keyboard produces it.
    private func keyName(_ recorded: String) -> String {
        var parts = recorded.split(separator: "-").map(String.init)
        let base = parts.removeLast()
        let modifiers = Set(parts.map { $0 == "Mod" || $0 == "Cmd" ? "Meta" : $0 })
        return ["Alt", "Ctrl", "Meta", "Shift"].filter(modifiers.contains).map { $0 + "-" }.joined() + base
    }

    // MARK: Doing a step

    private func perform(_ step: [String: Any]) {
        switch step["do"] as? String {
        case "type":
            // An input method commits what it has marked before another key is typed.
            let typed: UITextView = editor.activeCellView() ?? editor.textView
            if typed.markedTextRange != nil { typed.unmarkText() }
            editor.flush()
            for scalar in (step["text"] as? String ?? "").unicodeScalars {
                let text = String(scalar)
                if editor.activeCellView() != nil { editor.pressInCell(text) } else { editor.press(text) }
            }
        case "compose":
            let view: UITextView = editor.activeCellView() ?? editor.textView
            var shown = step["texts"] as? [String] ?? []
            if let text = step["text"] as? String {
                for scalar in text.unicodeScalars { shown.append((shown.last ?? "") + String(scalar)) }
            }
            for marked in shown {
                view.setMarkedText(marked, selectedRange: NSRange(location: (marked as NSString).length, length: 0))
                editor.flush()
            }
            if step["open"] as? Bool == true { return }
            view.unmarkText()
            editor.flush()
        case "wait":
            RunLoop.main.run(until: Date().addingTimeInterval((step["ms"] as? Double ?? 0) / 1000))
        case "intent":
            for _ in 0..<(step["times"] as? Int ?? 1) { intent(step["intent"] as? [String: Any] ?? [:]) }
        case "replace":
            replace(step)
        case "remote":
            let steps = step["steps"] ?? []
            let json = String(data: (try? JSONSerialization.data(withJSONObject: steps)) ?? Data("[]".utf8), encoding: .utf8)!
            editor.transact(steps: json, undoable: step["undoable"] as? Bool ?? true)
        case "decorate":
            if let find = step["find"] as? [String: Any] { return editor.find(find) }
            let decorations = (step["decorations"] as? [[String: Any]] ?? []).map { decoration in
                var decoration = decoration
                for end in ["anchor", "head"] where decoration[end] != nil { decoration[end] = mapped(decoration[end]) }
                return decoration
            }
            editor.decorate(group: step["group"] as? String ?? "", decorations)
        default:
            break
        }
    }

    // The keyboard changing text it did not just type (autocorrection): one replacement through
    // UITextInput, the caret then where the recording says the view put it.
    private func replace(_ step: [String: Any]) {
        guard let from = point(step["from"]), let to = point(step["to"]), let index = editor.blockIndex(from.block) else { return }
        if editor.blocks[index].gridCell != nil { editor.enterCell(from.block, offset: to.offset) }
        let view: UITextView = editor.activeCellView() ?? editor.textView
        let base = view === editor.textView ? editor.start(index) : 0
        guard let start = view.position(from: view.beginningOfDocument, offset: base + from.offset),
            let end = view.position(from: view.beginningOfDocument, offset: base + to.offset),
            let range = view.textRange(from: start, to: end)
        else { return }
        let text = step["text"] as? String ?? ""
        // Asked first, as the keyboard does and a call of `replace` does not.
        let asked = NSRange(location: base + from.offset, length: to.offset - from.offset)
        let may = (view as? CellTextView).map { editor.cellShouldChange($0, asked, text) } ?? editor.textView(editor.textView, shouldChangeTextIn: asked, replacementText: text)
        let before = editor.lastUpdate?.rev
        // Nothing is replaced: the emoji picker and dictation type it, at the caret.
        if may, asked.length == 0 {
            if view.selectedRange != asked { view.selectedRange = asked }
            view.insertText(text)
        } else if may { view.replace(range, withText: text) }
        editor.flush()
        // Where a rule has made something else of it, the caret is the engine's.
        if editor.lastUpdate?.rev != before, editor.lastUpdate?.ruled != nil { return }
        let selection = step["selection"] as? [String: Any]
        if let anchor = point(selection?["anchor"]), let head = point(selection?["head"]), anchor.block == head.block {
            let wanted = NSRange(location: base + min(anchor.offset, head.offset), length: abs(head.offset - anchor.offset))
            if view.selectedRange != wanted { view.selectedRange = wanted }
        }
        editor.flush()
    }

    private func intent(_ intent: [String: Any]) {
        let type = intent["type"] as? String ?? ""
        let cell = editor.activeCellView()
        switch type {
        case "key":
            // An input method keeps its keys to itself: only the engine can be asked what the recording has.
            if editor.isComposing { return send(intent) }
            let name = keyName(intent["key"] as? String ?? "")
            let taken = cell != nil ? editor.keyInCell(name) : editor.hardwareKey(name)
            if !taken { handled = false }
        case "split":
            // Return, as the keyboard types it.
            if cell != nil { editor.pressInCell("\n") } else { editor.press("\n") }
        case "lineBreak":
            // Shift-Return on a hardware keyboard; what the adapter does not take, UIKit types as Return.
            let taken = cell != nil ? editor.keyInCell("Shift-Enter") : editor.hardwareKey("Shift-Enter")
            if !taken { if cell != nil { editor.pressInCell("\n") } else { editor.press("\n") } }
        case "delete":
            if intent["direction"] as? String == "forward" {
                // fn-Delete on a hardware keyboard: the adapter's key, or UIKit's forward delete.
                if cell != nil { send(intent) } else if !editor.hardwareKey("Delete") { editor.deleteForward() }
            } else if cell != nil {
                editor.backspaceInCell()
            } else {
                editor.backspace()
            }
        case "paste":
            var item: [String: Any] = [:]
            if let text = intent["text"] as? String { item["public.utf8-plain-text"] = text }
            if let html = intent["html"] as? String { item["public.html"] = html }
            if let fragment = intent["fragment"] { item[PlumeEditor.fragmentType] = try? JSONSerialization.data(withJSONObject: fragment) }
            pasteboard.setItems([item])
            // Only a copy of the editor's own has one, and only while it is the last.
            editor.copiedChange = intent["fragment"] == nil ? nil : pasteboard.changeCount
            editor.pasteFromPasteboard(pasteboard)
        case "select":
            guard let anchor = point(intent["anchor"]), let head = point(intent["head"]) else { return send(intent) }
            if intent["blocks"] as? Bool == true || intent["cells"] as? Bool == true { return send(intent) }
            if anchor.block == head.block, let index = editor.blockIndex(anchor.block), editor.blocks[index].gridCell != nil {
                // A selection by touch inside one cell: the cell editor there.
                editor.enterCell(anchor.block, offset: anchor.offset)
                if let view = editor.activeCellView(), anchor != head {
                    view.selectedRange = NSRange(location: min(anchor.offset, head.offset), length: abs(head.offset - anchor.offset))
                    editor.syncSelection()
                }
                return
            }
            // Backward, or across a grid's edge: the adapter has no native way to make it.
            let forward = (editor.textOffset(anchor) ?? 0) <= (editor.textOffset(head) ?? 0)
            if !forward || !editor.selectNatively(anchor, head) { send(intent) }
        case "command":
            var args = intent["args"]
            if var named = args as? [String: Any], let id = named["id"] as? String {
                named["id"] = pageToId[id] ?? id
                args = named
            }
            editor.command(intent["name"] as? String ?? "", args: args)
        case "event":
            let target = key(intent["key"] as? String ?? "")
            let payload = intent["payload"] as? [String: Any] ?? [:]
            switch intent["name"] as? String {
            case "toggle": editor.toggle(container: target)
            case "editCell":
                editor.editCell(
                    block: target, row: payload["row"] as? Int ?? 0, column: payload["column"] as? Int ?? 0,
                    text: payload["text"] as? String ?? "")
            case let name?: editor.event(name, block: target)
            default: send(intent)
            }
        default:
            send(intent)
        }
    }

    // An intent as it is, its ordinals made keys.
    private func send(_ intent: [String: Any]) {
        var sent = intent
        for field in ["anchor", "head", "from", "to"] where sent[field] != nil { sent[field] = mapped(sent[field]) }
        if let target = sent["key"] as? String, sent["type"] as? String == "event" { sent["key"] = key(target) }
        editor.send(sent)
    }

    // MARK: Comparing

    private func compare(_ expect: [String: Any], start: Bool) -> String? {
        if let found = compareBlocks(expect["blocks"] as? [Any] ?? []) { return found }
        if let found = compareSelection(expect["selection"]) { return found }
        if let found = compareFormat(expect["format"] as? [String: Any]) { return found }
        if !start {
            if let want = expect["handled"] as? Bool {
                let have = handled ?? editor.lastUpdate?.handled ?? false
                if want != have { return "handled: want \(want), have \(have)" }
            }
            if let found = compareFind(expect["find"] as? [String: Any]) { return found }
            if let found = compareRequests(expect["requests"] as? [[String: Any]] ?? []) { return found }
        }
        if !(expect["composing"] is NSNull), expect["composing"] != nil {
            if !editor.isComposing { return "composing: want a composition, the view has none (marked in a cell \(editor.activeCellView()?.markedTextRange != nil), in the page \(editor.textView.markedTextRange != nil), engine \(editor.lastUpdate?.composing != nil))" }
        } else if editor.isComposing {
            return "composing: the view is still composing"
        }
        if let mismatch = editor.mismatch() { return "the view and the engine disagree: \(mismatch)" }
        return nil
    }

    private func compareBlocks(_ list: [Any]) -> String? {
        var wanted: [[String: Any]] = []
        for entry in list {
            if let id = entry as? String {
                guard let object = expected[id] else { return "blocks: \(id) is named but was never described" }
                wanted.append(object)
            } else if let object = entry as? [String: Any] {
                if let id = object["key"] as? String { expected[id] = object }
                wanted.append(object)
            }
        }
        let have = editor.blocks
        if wanted.count != have.count {
            return "blocks: want \(wanted.count) (\(wanted.map { "\($0["type"] ?? "?")" }.joined(separator: ", "))), have \(have.count) (\(have.map(\.type).joined(separator: ", ")))"
        }
        for (index, object) in wanted.enumerated() {
            var real = object
            real["key"] = key(object["key"] as? String ?? "")
            real["containers"] = (object["containers"] as? [[String: Any]] ?? []).map { container in
                var container = container
                container["key"] = key(container["key"] as? String ?? "")
                return container
            }
            let want = Block(real)
            let block = have[index]
            let name = "block \(index + 1) (\(object["key"] as? String ?? "?"))"
            if want != block { return "\(name): \(difference(want, block))" }
            if let shown = editor.shownText(index), shown != want.text {
                return "\(name) shows \"\(shown)\", want \"\(want.text)\""
            }
        }
        return nil
    }

    // The first field two blocks differ in, keys as ordinals.
    private func difference(_ want: Block, _ have: Block) -> String {
        let ordinal = { (key: String) in self.toOrdinal[key] ?? key }
        if want.key != have.key { return "key: want \(ordinal(want.key)), have \(ordinal(have.key))" }
        if want.kind != have.kind { return "kind: want \(want.kind), have \(have.kind)" }
        if want.type != have.type { return "type: want \(want.type), have \(have.type)" }
        if want.attrs != have.attrs { return "attrs: want \(want.attrs), have \(have.attrs)" }
        if want.text != have.text { return "text: want \"\(want.text)\", have \"\(have.text)\"" }
        if want.containers != have.containers {
            let show = { (containers: [Container]) in
                containers.map { "\(ordinal($0.key)):\($0.type)\($0.attrs.isEmpty ? "" : "\($0.attrs)") \($0.style)" }.joined(separator: " / ")
            }
            return "containers: want \(show(want.containers)), have \(show(have.containers))"
        }
        if want.lead != have.lead { return "lead: want \(want.lead), have \(have.lead)" }
        if want.runs != have.runs {
            let show = { (runs: [MarkRun]) in runs.map { "\($0.from)-\($0.to) \($0.marks.map(\.type))" }.joined(separator: ", ") }
            return "runs: want [\(show(want.runs))], have [\(show(have.runs))]"
        }
        if want.atoms != have.atoms { return "atoms: want \(want.atoms.map { "\($0.at) \($0.type)" }), have \(have.atoms.map { "\($0.at) \($0.type)" })" }
        if want.code != have.code { return "code: want \(want.code), have \(have.code)" }
        if want.view != have.view { return "view: want \(String(describing: want.view)), have \(String(describing: have.view))" }
        if want.label != have.label { return "label: want \(want.label ?? "none"), have \(have.label ?? "none")" }
        if want.decorations != have.decorations {
            let show = { (list: [Decoration]) in list.map { "\($0.group)/\($0.type)/\($0.id) \($0.from)-\($0.to)" } }
            return "decorations: want \(show(want.decorations)), have \(show(have.decorations))"
        }
        return "differs"
    }

    private func compareSelection(_ value: Any?) -> String? {
        let have = editor.selection
        let ordinal = { (point: Point) in "\(self.toOrdinal[point.block] ?? point.block):\(point.offset)" }
        let show = { (range: SelectionRange?) in
            range.map { "\(ordinal($0.anchor))→\(ordinal($0.head))\($0.blocks ? " blocks" : "")\($0.cells ? " cells" : "")" } ?? "none"
        }
        guard let object = value as? [String: Any] else {
            return have == nil ? nil : "selection: want none, have \(show(have))"
        }
        guard let anchor = point(object["anchor"]), let head = point(object["head"]) else { return "selection: unreadable" }
        let want = SelectionRange(
            anchor: anchor, head: head, blocks: object["blocks"] as? Bool ?? false, cells: object["cells"] as? Bool ?? false)
        if want != have { return "selection: want \(show(want)), have \(show(have))" }
        // What the text view shows: its range is the selection's, when the page's text holds it.
        if !want.blocks, !want.cells, editor.activeCellView() == nil, editor.textView.markedTextRange == nil,
            let a = editor.textOffset(want.anchor), let h = editor.textOffset(want.head),
            let ai = editor.blockIndex(want.anchor.block), let hi = editor.blockIndex(want.head.block),
            editor.blocks[ai].gridCell == nil, editor.blocks[hi].gridCell == nil
        {
            let shown = editor.textView.selectedRange
            let wanted = NSRange(location: min(a, h), length: abs(h - a))
            if shown != wanted { return "selection shown: the text view has \(shown), want \(wanted)" }
        }
        if let cell = editor.activeCellView(), !want.cells, want.anchor.block == want.head.block, want.head.block == cell.key {
            let wanted = NSRange(location: min(want.anchor.offset, want.head.offset), length: abs(want.head.offset - want.anchor.offset))
            if cell.selectedRange != wanted { return "selection shown: the cell editor has \(cell.selectedRange), want \(wanted)" }
        }
        return nil
    }

    private func compareFormat(_ object: [String: Any]?) -> String? {
        guard let object else { return nil }
        let have = editor.format
        let marks = object["marks"] as? [String] ?? []
        if marks != (have?.marks ?? []) { return "format marks: want \(marks), have \(have?.marks ?? [])" }
        if let block = object["block"] as? [String: Any] {
            let type = block["type"] as? String ?? ""
            let attrs = (block["attrs"] as? [String: Any] ?? [:]).mapValues(JSON.init)
            if type != have?.block?.type || attrs != have?.block?.attrs {
                return "format block: want \(type) \(attrs), have \(have?.block?.type ?? "none") \(have?.block?.attrs ?? [:])"
            }
        } else if have?.block != nil {
            return "format block: want none, have \(have?.block?.type ?? "")"
        }
        return nil
    }

    private func compareFind(_ object: [String: Any]?) -> String? {
        var wanted = object
        if var at = object?["at"] as? [String: Any] {
            for end in ["anchor", "head"] { at[end] = mapped(at[end]) }
            wanted?["at"] = at
        }
        let want = FindStatus(wanted)
        return want == editor.findStatus ? nil : "find: want \(String(describing: want)), have \(String(describing: editor.findStatus))"
    }

    private func compareRequests(_ wanted: [[String: Any]]) -> String? {
        let have: [JSON] = editor.requests.map { request in
            var object: [String: Any] = ["type": request.type]
            if let node = request.node { object["node"] = node }
            if request.type == "openLink" { object["attrs"] = request.attrs.mapValues(\.any) }
            if let name = request.name { object["name"] = name }
            if let id = request.id {
                let page = idToPage[id] ?? "page\(idToPage.count + 1)"
                idToPage[id] = page
                pageToId[page] = id
                object["id"] = page
            }
            if request.payload != .null { object["payload"] = request.payload.any }
            return JSON(object)
        }
        let want = wanted.map { JSON($0) }
        if want != have { return "requests: want \(wanted), have \(have.map(\.any))" }
        return nil
    }
}

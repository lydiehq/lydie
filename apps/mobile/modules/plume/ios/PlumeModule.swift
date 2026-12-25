import ExpoModulesCore
import PlumeKit
import UIKit

// The wrapper React Native sees. Everything about editing is in PlumeKit, which knows
// nothing of React Native.
public class PlumeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("Plume")

        View(PlumeView.self) {
            Events("onDocument", "onState", "onScrolled", "onOpenLink", "onRequest", "onTypeahead", "onError")

            // { id, json }: the document as ProseMirror JSON. A new id opens it; the same id
            // with other JSON replaces what is shown (a change from elsewhere), unless there are
            // edits not yet reported: those are reported instead, and the next save wins, as in
            // the WebView.
            Prop("document") { (view: PlumeView, document: [String: String]) in
                view.open(id: document["id"] ?? "", json: document["json"] ?? "")
            }

            Prop("insets") { (view: PlumeView, insets: [String: Double]) in
                view.setInsets(top: insets["top"] ?? 0, bottom: insets["bottom"] ?? 0)
            }

            Prop("editable") { (view: PlumeView, editable: Bool) in
                if !editable { view.report() }
                view.editor.textView.isEditable = editable
            }

            Prop("placeholder") { (view: PlumeView, placeholder: String?) in
                view.editor.placeholder = placeholder
            }

            // Replaces the `[[query` or `/query` being typed (`onTypeahead`) with a command's
            // result: `insertWikiLink` with { target }, or a block command. False when the
            // person has typed on and there is none.
            AsyncFunction("complete") { (view: PlumeView, name: String, args: [String: Any]?) -> Bool in
                guard let typeahead = view.editor.typeahead else { return false }
                view.editor.complete(typeahead, command: name, args: args)
                return true
            }.runOnQueue(.main)

            AsyncFunction("command") { (view: PlumeView, name: String, args: [String: Any]?) in
                view.command(name, args: args)
            }.runOnQueue(.main)

            // Dev builds' end-to-end probe (src/editor/plume-probe.ts): edits the way the keyboard
            // does and answers what the view holds. `steps`: { op, text?, at? } in order.
            AsyncFunction("probe") { (view: PlumeView, steps: [[String: Any]]) -> [String: Any] in
                view.probe(steps)
            }.runOnQueue(.main)

            // Unsaved edits now, as the answer ({ id, changes }, or null) rather than an `onDocument`
            // event: a page flushes as it is being removed, and events from a view on its way out
            // never reach JavaScript.
            AsyncFunction("flush") { (view: PlumeView) -> [String: String]? in
                view.report(emit: false)
            }.runOnQueue(.main)

            // The whole document ({ id, json }), for a save whose changes did not fit.
            AsyncFunction("document") { (view: PlumeView) -> [String: String]? in
                view.wholeDocument()
            }.runOnQueue(.main)
        }
    }
}

final class PlumeView: ExpoView {
    let editor: PlumeEditor
    let onDocument = EventDispatcher()
    let onState = EventDispatcher()
    let onScrolled = EventDispatcher()
    let onOpenLink = EventDispatcher()
    let onRequest = EventDispatcher()
    let onTypeahead = EventDispatcher()
    let onError = EventDispatcher()
    // For the probe: how long the last open took, and the last report.
    private var timings: [String: Any] = [:]

    private var id = ""
    private var loaded = ""
    private var dirty = false
    // How many documents the view has been given: a save coming back must not add one.
    private var loads = 0
    private var keyboard = CGRect.null
    // What the app keeps over the bottom of the view: the safe area, and its toolbar while editing.
    private var bottomInset: CGFloat = 0
    // Every document report any view sent, for the probe to tell a lost event from a missing one.
    private static var reports = 0
    private var timer: Timer?
    // How long after the last edit the document is reported, as the editor in the WebView does.
    private static let saveDelay = 0.4

    required init(appContext: AppContext? = nil) {
        editor = PlumeEditor(engine: Engine(script: Self.script))
        super.init(appContext: appContext)
        let textView = editor.textView
        textView.backgroundColor = .clear
        textView.frame = bounds
        textView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(textView)
        editor.onChange = { [weak self] in self?.state() }
        editor.onDocumentChange = { [weak self] in self?.changed() }
        editor.onScroll = { [weak self] offset in self?.onScrolled(["y": offset]) }
        // A tap on a wiki link pill ("wikiLink", its target) or on linked text ("link", its href).
        editor.onOpenLink = { [weak self] type, attrs in
            guard let self else { return }
            self.onOpenLink(["id": self.id, "type": type, "attrs": attrs.mapValues(\.any)])
        }
        // What the engine asks of the app by name. "editLink" (Mod-k, with the link's href) opens
        // PlumeKit's own sheet; the app hears of it too.
        editor.onRequest = { [weak self] name, payload in
            guard let self else { return }
            if name == "editLink" { self.editor.openLinkEditor(href: payload["href"]?.string) }
            self.onRequest(["id": self.id, "name": name, "payload": payload.any])
        }
        editor.onTypeahead = { [weak self] typeahead in
            guard let self else { return }
            guard let typeahead else { return self.onTypeahead(["id": self.id, "trigger": NSNull(), "query": ""]) }
            self.onTypeahead(["id": self.id, "trigger": typeahead.trigger, "query": typeahead.query])
        }
        editor.onError = { [weak self] message in
            guard let self else { return }
            self.onError(["id": self.id, "message": message])
        }
        // A WebView keeps the caret above the keyboard by itself; a text view has to be told.
        NotificationCenter.default.addObserver(
            forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main
        ) { [weak self] note in
            guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            self?.keyboard = frame
            self?.avoidKeyboard()
        }
        for name in [UITextView.textDidBeginEditingNotification, UITextView.textDidEndEditingNotification] {
            // The page's text and its grid cells' text views alike.
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                guard let self, let view = note.object as? UITextView, self.editor.owns(view) else { return }
                // As the WebView does, leaving the text saves it; moving into a cell is not leaving.
                if note.name == UITextView.textDidEndEditingNotification {
                    DispatchQueue.main.async {
                        if !self.editor.isEditing { self.report() }
                        self.state()
                    }
                    return
                }
                self.state()
            }
        }
    }

    private static let script: String = {
        let bundles = [Bundle(for: PlumeView.self), Bundle.main]
        for bundle in bundles {
            let engine =
                bundle.url(forResource: "PlumeEngine", withExtension: "bundle").flatMap(Bundle.init(url:)) ?? bundle
            if let url = engine.url(forResource: "plume-engine", withExtension: "js"),
                let script = try? String(contentsOf: url, encoding: .utf8)
            {
                return script
            }
        }
        fatalError("plume-engine.js is not in the app: run `bun run build:plume` before building")
    }()

    func open(id: String, json: String) {
        guard !json.isEmpty, id != self.id || json != loaded else { return }
        if id == self.id && (dirty || editor.textView.markedTextRange != nil) {
            report()
            return
        }
        report()
        self.id = id
        loaded = json
        loads += 1
        let start = CFAbsoluteTimeGetCurrent()
        CATransaction.begin()
        CATransaction.setCompletionBlock { [weak self] in
            self?.timings["firstFrameMs"] = (CFAbsoluteTimeGetCurrent() - start) * 1000
        }
        editor.load(json: json)
        CATransaction.commit()
        timings["openEngineMs"] = editor.openEngineMs
        timings["openViewMs"] = editor.openViewMs
        timings["openBytes"] = json.utf8.count
        state()
    }

    func setInsets(top: Double, bottom: Double) {
        var inset = editor.textView.textContainerInset
        inset.top = top + 8
        inset.bottom = bottom + 40
        editor.textView.textContainerInset = inset
        editor.textView.verticalScrollIndicatorInsets = UIEdgeInsets(top: top, left: 0, bottom: bottom, right: 0)
        bottomInset = CGFloat(bottom)
        avoidKeyboard()
        editor.refreshGutter()
    }

    // The part of the view the keyboard covers, and the app's toolbar above it, as room below
    // the text. The app's inset already counts the safe area the keyboard covers.
    private func avoidKeyboard() {
        let textView = editor.textView
        guard let window else { return }
        let covered = convert(bounds, to: window).intersection(keyboard)
        let bottom = covered.isNull || covered.height == 0 ? 0 : covered.height + bottomInset - window.safeAreaInsets.bottom
        guard textView.contentInset.bottom != max(0, bottom) else { return }
        textView.contentInset.bottom = max(0, bottom)
        editor.revealSelection()
    }

    func command(_ name: String, args: [String: Any]?) {
        switch name {
        case "focus": editor.textView.becomeFirstResponder()
        case "blur": editor.textView.resignFirstResponder()
        default: editor.command(name, args: args)
        }
    }

    private func changed() {
        dirty = true
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: Self.saveDelay, repeats: false) { [weak self] _ in
            self?.report()
        }
    }

    // What changed since the last report, as `Session.changes()` gives it: JavaScript saves only
    // those blocks (`saveChanges`) and asks for `wholeDocument` when they do not fit.
    @discardableResult
    func report(emit: Bool = true) -> [String: String]? {
        timer?.invalidate()
        guard dirty else { return nil }
        let start = CFAbsoluteTimeGetCurrent()
        guard let changes = editor.engine.changes() else {
            onError(["id": id, "message": "The editor could not say what changed: \(editor.engine.failure ?? "unknown")"])
            return nil
        }
        dirty = false
        timings["changesMs"] = (CFAbsoluteTimeGetCurrent() - start) * 1000
        timings["changesBytes"] = changes.utf8.count
        Self.reports += 1
        let reported = ["id": id, "changes": changes]
        if emit { onDocument(reported) }
        return reported
    }

    func wholeDocument() -> [String: String]? {
        let start = CFAbsoluteTimeGetCurrent()
        guard let json = editor.engine.document() else { return nil }
        timings["documentMs"] = (CFAbsoluteTimeGetCurrent() - start) * 1000
        timings["documentBytes"] = json.utf8.count
        return ["id": id, "json": json]
    }

    func probe(_ steps: [[String: Any]]) -> [String: Any] {
        let blocks = { self.editor.blocks }
        func find(_ text: String) -> Int? {
            blocks().firstIndex { $0.text == text } ?? blocks().firstIndex { $0.text.hasPrefix(text) }
        }
        var failures: [String] = []
        for step in steps {
            let op = step["op"] as? String ?? ""
            let text = step["text"] as? String ?? ""
            switch op {
            case "focus":
                editor.textView.becomeFirstResponder()
            case "caret":
                guard let index = find(text) else { failures.append("no block \"\(text)\""); continue }
                if step["at"] as? String == "start" { editor.caret(block: index, offset: 0) } else { editor.caretAtEnd(of: index) }
            case "press":
                editor.press(text)
            case "show":
                editor.textView.layoutIfNeeded()
                editor.textView.scrollRangeToVisible(editor.textView.selectedRange)
            case "backspace":
                editor.backspace()
            case "select":
                // `text` from offset `at` (a number), `length` characters.
                guard let index = find(text) else { failures.append("no block \"\(text)\""); continue }
                // Numbers from JavaScript arrive as Double.
                let number = { (key: String) in (step[key] as? NSNumber)?.intValue ?? 0 }
                editor.caret(block: index, offset: number("from"), length: number("length"))
            case "key":
                if !editor.key(text) { failures.append("\(text) not handled") }
            case "cell":
                // The keyboard into a grid cell's text view, at its end.
                guard let index = find(text), editor.enterCell(blocks()[index].key) else {
                    failures.append("no cell \"\(text)\""); continue
                }
            case "cellPress":
                editor.pressInCell(text)
            case "cellKey":
                if !editor.keyInCell(text) { failures.append("\(text) not handled in a cell") }
            case "sheet":
                // Types into the open sheet (a link's address, a cell) and presses Done.
                guard let sheet = editor.presentedSheet else { failures.append("no sheet"); continue }
                sheet.text.text = text
                sheet.done()
            case "toggle":
                guard let index = find(text),
                    let task = blocks()[index].containers.last(where: { $0.style.marker?.kind == "checkbox" })
                else { failures.append("no task \"\(text)\""); continue }
                editor.toggle(container: task.key)
            default:
                failures.append("unknown step \(op)")
            }
        }
        return [
            "keys": blocks().map(\.key), "texts": blocks().map(\.text), "loads": loads, "reports": Self.reports,
            "focused": editor.isEditing, "mismatch": editor.mismatch() ?? NSNull(),
            "failures": failures, "insetTop": editor.textView.textContainerInset.top,
            "offset": editor.textView.contentOffset.y,
            "placeholder": editor.overlays["p"] != nil, "sheet": editor.presentedSheet?.text.text ?? NSNull(),
            "typeahead": editor.typeahead.map { ["trigger": $0.trigger, "query": $0.query] } ?? NSNull(),
            "timings": timings, "atoms": blocks().map { $0.atoms.map { ["type": $0.type, "attrs": $0.attrs.mapValues(\.any)] } },
            // The caret's bottom and the keyboard's top, in the window.
            "caretBottom": caretBottom(), "keyboardTop": keyboard.isNull ? NSNull() : keyboard.minY,
        ]
    }

    private func caretBottom() -> Any {
        let textView = editor.textView
        guard let window, let end = textView.selectedTextRange?.end else { return NSNull() }
        return textView.convert(textView.caretRect(for: end), to: window).maxY
    }

    private func state() {
        guard let format = editor.format else { return }
        onState([
            "id": id,
            "focused": editor.isEditing,
            "hasSelection": editor.hasSelection,
            "marks": format.marks,
            "block": format.block?.type ?? "",
            "level": format.block?.attrs["level"]?.int ?? 0,
            "containers": format.containers,
            "canUndo": format.canUndo,
            "canRedo": format.canRedo,
            "canIndent": format.can["indent"] ?? false,
            "canOutdent": format.can["outdent"] ?? false,
        ])
    }
}

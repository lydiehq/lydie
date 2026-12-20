import ExpoModulesCore
import PlumeKit
import UIKit

// The wrapper React Native sees. Everything about editing is in PlumeKit, which knows
// nothing of React Native.
public class PlumeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("Plume")

        View(PlumeView.self) {
            Events("onDocument", "onState", "onScrolled", "onOpenLink", "onRequest")

            // { id, json }: the document as ProseMirror JSON. A new id opens it; the same id
            // with other JSON replaces what is shown (a change from elsewhere).
            Prop("document") { (view: PlumeView, document: [String: String]) in
                view.open(id: document["id"] ?? "", json: document["json"] ?? "")
            }

            Prop("insets") { (view: PlumeView, insets: [String: Double]) in
                view.setInsets(top: insets["top"] ?? 0, bottom: insets["bottom"] ?? 0)
            }

            Prop("editable") { (view: PlumeView, editable: Bool) in
                view.editor.textView.isEditable = editable
            }

            AsyncFunction("command") { (view: PlumeView, name: String, args: [String: Any]?) in
                view.command(name, args: args)
            }.runOnQueue(.main)

            // Dev builds' end-to-end probe (src/editor/plume-probe.ts): edits the way the keyboard
            // does and answers what the view holds. `steps`: { op, text?, at? } in order.
            AsyncFunction("probe") { (view: PlumeView, steps: [[String: Any]]) -> [String: Any] in
                view.probe(steps)
            }.runOnQueue(.main)

            // Unsaved edits now, as the answer ({ id, json }, or null) rather than an `onDocument`
            // event: a page flushes as it is being removed, and events from a view on its way out
            // never reach JavaScript.
            AsyncFunction("flush") { (view: PlumeView) -> [String: String]? in
                view.report(emit: false)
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
        // What the engine asks of the app by name: "editLink" (Mod-k) with the link's href.
        editor.onRequest = { [weak self] name, payload in
            guard let self else { return }
            self.onRequest(["id": self.id, "name": name, "payload": payload.any])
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
            NotificationCenter.default.addObserver(
                forName: name, object: textView, queue: .main
            ) { [weak self] _ in self?.state() }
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
        report()
        self.id = id
        loaded = json
        loads += 1
        editor.load(json: json)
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
        if textView.isFirstResponder { textView.scrollRangeToVisible(textView.selectedRange) }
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

    @discardableResult
    func report(emit: Bool = true) -> [String: String]? {
        timer?.invalidate()
        guard dirty else { return nil }
        dirty = false
        loaded = editor.engine.document()
        Self.reports += 1
        let document = ["id": id, "json": loaded]
        if emit { onDocument(document) }
        return document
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
            "focused": editor.textView.isFirstResponder, "mismatch": editor.mismatch() ?? NSNull(),
            "failures": failures, "insetTop": editor.textView.textContainerInset.top,
            "offset": editor.textView.contentOffset.y,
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
            "focused": editor.textView.isFirstResponder,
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

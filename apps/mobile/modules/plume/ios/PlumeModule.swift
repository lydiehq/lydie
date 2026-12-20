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
            }

            // Reports unsaved edits now. Resolves once `onDocument` has been sent.
            AsyncFunction("flush") { (view: PlumeView) in
                view.report()
            }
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
        editor.load(json: json)
        state()
    }

    func setInsets(top: Double, bottom: Double) {
        var inset = editor.textView.textContainerInset
        inset.top = top + 8
        inset.bottom = bottom + 40
        editor.textView.textContainerInset = inset
        editor.textView.verticalScrollIndicatorInsets = UIEdgeInsets(top: top, left: 0, bottom: bottom, right: 0)
        editor.refreshGutter()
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

    func report() {
        timer?.invalidate()
        guard dirty else { return }
        dirty = false
        loaded = editor.engine.document()
        onDocument(["id": id, "json": loaded])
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

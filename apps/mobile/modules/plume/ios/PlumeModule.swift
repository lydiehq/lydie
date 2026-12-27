import ExpoModulesCore
import PlumeKit
import UIKit

// The wrapper React Native sees. Everything about editing is in PlumeKit, which knows
// nothing of React Native.
public class PlumeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("Plume")

        // At sign-out: the images the editors loaded, in memory and on disk, and the app's responses.
        Function("clearNetworkCaches") {
            DispatchQueue.main.async { PlumeEditor.clearImages() }
            URLCache.shared.removeAllCachedResponses()
        }

        // A hosted workspace is open: its first page should not wait for the engine to start.
        Function("prepareHosted") {
            DispatchQueue.main.async { PlumeView.prepareHosted() }
        }

        // What the app still asks of a hosted page's replica as its screen goes, by the key it was
        // opened with. Not calls of the view: React may have removed that, and with it the event
        // that told of the last key pressed.
        AsyncFunction("yjsStateVector") { (key: String) -> String in
            try PlumeView.replica(key).engine.stateVector()
        }.runOnQueue(.main)

        AsyncFunction("yjsState") { (key: String, vector: String) -> String in
            let editor = try PlumeView.replica(key)
            editor.flush()
            return try editor.engine.state(vector: vector)
        }.runOnQueue(.main)

        AsyncFunction("closeYjs") { (key: String) -> [String: Any] in
            let editor = try PlumeView.replica(key)
            PlumeView.replicas[key] = nil
            return try editor.closeShared().json
        }.runOnQueue(.main)

        // Keeps an account's database out of the device's backups. Files that do not exist are passed over.
        Function("excludeFromBackup") { (paths: [String]) in
            for path in paths where FileManager.default.fileExists(atPath: path) {
                var url = URL(fileURLWithPath: path)
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try url.setResourceValues(values)
            }
        }

        View(PlumeView.self) {
            Events("onDocument", "onState", "onScrolled", "onOpenLink", "onRequest", "onTypeahead", "onFind", "onFindAsked", "onPasteImages", "onImage", "onYjs", "onError")

            // { id, json }: the document as ProseMirror JSON. A new id opens it; the same id
            // with other JSON replaces what is shown (a change from elsewhere), unless there are
            // edits not yet reported: those are reported instead, and the next save wins, as in
            // the WebView.
            Prop("document") { (view: PlumeView, document: [String: String]) in
                view.given = (document["id"] ?? "", document["json"] ?? "")
            }

            // A page opens with the other props set: the engine is told the placeholder then.
            OnViewDidUpdateProps { (view: PlumeView) in
                guard let (id, json) = view.given else { return }
                view.given = nil
                view.open(id: id, json: json)
            }

            Prop("insets") { (view: PlumeView, insets: [String: Double]) in
                view.setInsets(top: insets["top"] ?? 0, bottom: insets["bottom"] ?? 0, below: insets["below"] ?? 0)
            }

            Prop("editable") { (view: PlumeView, editable: Bool) in
                if !editable { view.report() }
                view.editor.isEditable = editable
            }

            // The `testID`s of the views beside this one that lie over the text's top and below its end
            // and move with it: a drag on one scrolls the text.
            Prop("beside") { (view: PlumeView, beside: [String]) in
                view.beside = beside
            }

            // The answer to an `onImage` ({ request, id, src, fresh }): { kind: "url", url },
            // { kind: "missing" } or { kind: "later" }.
            AsyncFunction("answerImage") { (view: PlumeView, request: Int, answer: [String: String]) in
                view.answer(request: request, answer)
            }.runOnQueue(.main)

            // Whether pasted images are the app's to store: `onPasteImages` with { uris }, files it removes.
            Prop("pastesImages") { (view: PlumeView, pastes: Bool) in
                view.pastesImages(pastes)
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

            // False when it changed nothing.
            AsyncFunction("command") { (view: PlumeView, name: String, args: [String: Any]?) -> Bool in
                view.command(name, args: args)
            }.runOnQueue(.main)

            // { query }, { step: 1 | -1 } or { close: true, select? }; `onFind` tells how it goes.
            AsyncFunction("find") { (view: PlumeView, request: [String: Any]) in
                view.editor.find(request)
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

            // A hosted page: a replica of its Yjs document, which the app's JavaScript holds
            // (apps/mobile/AGENTS.md, "The editor of hosted pages"). `onYjs` tells of what the person
            // does, at once; these answer with their own.
            // `key`: the replica's name for the module's functions, until `closeYjs`.
            AsyncFunction("openYjs") { (view: PlumeView, key: String, id: String, config: [String: Any]) -> [String: Any] in
                try view.openShared(key: key, id: id, config: config)
            }.runOnQueue(.main)

            AsyncFunction("applyYjs") { (view: PlumeView, updates: [String]) -> [String: Any] in
                let json = String(data: try JSONSerialization.data(withJSONObject: updates), encoding: .utf8)!
                return try view.editor.shared("applyUpdates", json).json
            }.runOnQueue(.main)

            AsyncFunction("applyAwareness") { (view: PlumeView, update: String) -> [String: Any] in
                try view.editor.shared("applyAwareness", update).json
            }.runOnQueue(.main)

            AsyncFunction("tickYjs") { (view: PlumeView) -> [String: Any] in
                try view.editor.shared("tick").json
            }.runOnQueue(.main)

            // The whole document ({ id, json }), for a save whose changes did not fit.
            AsyncFunction("document") { (view: PlumeView) -> [String: String]? in
                view.wholeDocument()
            }.runOnQueue(.main)
        }
    }
}

struct NoReplica: LocalizedError {
    var errorDescription: String? { "no hosted page is open under this key" }
}

final class PlumeView: ExpoView {
    let editor: PlumeEditor
    let onDocument = EventDispatcher()
    let onState = EventDispatcher()
    let onScrolled = EventDispatcher()
    let onOpenLink = EventDispatcher()
    let onRequest = EventDispatcher()
    let onTypeahead = EventDispatcher()
    let onFind = EventDispatcher()
    let onFindAsked = EventDispatcher()
    let onPasteImages = EventDispatcher()
    let onImage = EventDispatcher()
    let onYjs = EventDispatcher()
    let onError = EventDispatcher()
    // For the probe: how long the last open took, and the last report.
    private var timings: [String: Any] = [:]

    var given: (id: String, json: String)?
    private var id = ""
    private var loaded = ""
    var beside: [String] = []
    // Images JavaScript has been asked for, until it answers.
    private var images: [Int: (ImageSource) -> Void] = [:]
    private var lastImage = 0
    private var dirty = false
    private var isHosted = false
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
        editor = PlumeEditor(engine: Engine(script: Self.script("plume-engine")))
        super.init(appContext: appContext)
        editor.opensInSteps = true
        let textView = editor.textView
        textView.backgroundColor = .clear
        textView.frame = bounds
        textView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(textView)
        editor.onChange = { [weak self] in self?.state() }
        editor.onDocumentChange = { [weak self] in self?.changed() }
        editor.onScroll = { [weak self] offset in self?.scrolled(offset) }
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
        editor.onFind = { [weak self] status in
            let report: Any = status.map { ["query": $0.query, "count": $0.count, "current": $0.current] as [String: Any] } ?? NSNull()
            self?.onFind(["report": report])
        }
        editor.onFindAsked = { [weak self] in self?.findAsked() }
        editor.resolveImage = { [weak self] src, fresh, done in
            // Asked while the view is being mounted, an event would have no one to hear it yet.
            DispatchQueue.main.async {
                guard let self else { return }
                self.lastImage += 1
                self.images[self.lastImage] = done
                self.onImage(["request": self.lastImage, "id": self.id, "src": src, "fresh": fresh])
            }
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
                        if !self.editor.isEditing {
                            self.editor.setFocused(false)
                            self.report()
                        }
                        self.state()
                    }
                    return
                }
                self.editor.setFocused(true)
                self.state()
            }
        }
    }

    // The hosted engine, which this view's page needs from its first call on.
    @discardableResult
    func hosted() -> PlumeEditor {
        guard !isHosted else { return editor }
        isHosted = true
        let engine = Self.spare ?? Self.hostedEngine()
        Self.spare = nil
        engine.onShared = { [weak self] output in self?.onYjs(output.json) }
        editor.use(engine)
        return editor
    }

    // An engine that has evaluated its script and has no page.
    private static var spare: Engine?
    private static var isPreparing = false

    private static func hostedEngine() -> Engine {
        let source = script("plume-hosted-engine")
        return Engine(script: source, name: "PlumeHosted")
    }

    static func prepareHosted() {
        guard spare == nil, !isPreparing else { return }
        isPreparing = true
        let engine = hostedEngine()
        engine.prepare {
            Self.isPreparing = false
            Self.spare = engine
        }
    }

    // Editors with a hosted page open, held until the app closes it.
    static var replicas: [String: PlumeEditor] = [:]

    static func replica(_ key: String) throws -> PlumeEditor {
        guard let editor = replicas[key] else { throw NoReplica() }
        return editor
    }

    func openShared(key: String, id: String, config: [String: Any]) throws -> [String: Any] {
        self.id = id
        images = [:]
        editor.imageScope = id
        let output = try hosted().openShared(config)
        Self.replicas[key] = editor
        // The next page's.
        Self.prepareHosted()
        timings["openEngineMs"] = editor.openEngineMs
        timings["openViewMs"] = editor.openViewMs
        loads += 1
        state()
        return output.json
    }

    // `end`: where the text ends, for what the app puts below it.
    private func scrolled(_ offset: CGFloat) {
        onScrolled(["y": offset, "end": editor.textEnd])
    }

    private static var scripts: [String: String] = [:]

    private static func script(_ name: String) -> String {
        if let script = scripts[name] { return script }
        let bundles = [Bundle(for: PlumeView.self), Bundle.main]
        for bundle in bundles {
            let engine =
                bundle.url(forResource: "PlumeEngine", withExtension: "bundle").flatMap(Bundle.init(url:)) ?? bundle
            if let url = engine.url(forResource: name, withExtension: "js"),
                let script = try? String(contentsOf: url, encoding: .utf8)
            {
                scripts[name] = script
                return script
            }
        }
        fatalError("\(name).js is not in the app: run `bun run build:plume` before building")
    }

    func findAsked() { onFindAsked() }

    func pastesImages(_ pastes: Bool) {
        editor.onPasteImages = pastes
            ? { [weak self] files in self?.onPasteImages(["uris": files.map(\.absoluteString)]) } : nil
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { FindKey.shared.remove(self) } else { FindKey.shared.add(self) }
    }

    override func didMoveToSuperview() {
        super.didMoveToSuperview()
        editor.scrolls(
            from: superview,
            isHead: { [weak self] touched in
                guard let self, !self.beside.isEmpty else { return false }
                var view: UIView? = touched
                while let at = view, at !== self.superview {
                    if let name = at.accessibilityIdentifier, self.beside.contains(name) { return true }
                    view = at.superview
                }
                return false
            },
            onDrag: { [weak self] in self?.cancelTouches() })
    }

    // React Native lets go of what was pressed, as its own scroll views have it do when they scroll:
    // its touch handler is a gesture recognizer, which being disabled cancels.
    private func cancelTouches() {
        var view: UIView? = superview
        while let at = view {
            for recognizer in at.gestureRecognizers ?? []
            where String(describing: type(of: recognizer)).contains("SurfaceTouchHandler") && recognizer.isEnabled {
                recognizer.isEnabled = false
                recognizer.isEnabled = true
            }
            view = at.superview
        }
    }

    func answer(request: Int, _ answer: [String: String]) {
        guard let done = images.removeValue(forKey: request) else { return }
        switch answer["kind"] {
        case "url": done(answer["url"].flatMap(URL.init(string:)).map(ImageSource.url) ?? .missing)
        case "later": done(.later)
        default: done(.missing)
        }
    }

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
        images = [:]
        editor.imageScope = id
        editor.load(json: json)
        CATransaction.commit()
        timings["openEngineMs"] = editor.openEngineMs
        timings["openViewMs"] = editor.openViewMs
        timings["openBytes"] = json.utf8.count
        state()
    }

    // `below`: room for what the app puts under the text.
    func setInsets(top: Double, bottom: Double, below: Double) {
        editor.setInsets(top: top + 8, bottom: bottom + below + 40)
        scrolled(editor.textView.contentOffset.y)
        editor.textView.verticalScrollIndicatorInsets = UIEdgeInsets(top: top, left: 0, bottom: bottom, right: 0)
        bottomInset = CGFloat(bottom)
        avoidKeyboard()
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

    func command(_ name: String, args: [String: Any]?) -> Bool {
        switch name {
        case "focus": editor.focus()
        case "blur": editor.blur()
        case "deleteBlock": return editor.deleteBlock()
        default: return editor.command(name, args: args)
        }
        return true
    }

    private func changed() {
        // Unfolding a callout to read it is no edit, and a hosted page's edits were told already.
        guard editor.isEditable, !isHosted else { return }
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
        editor.finishOpening()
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
            case "typeLater":
                typeLater(text)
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
            "failures": failures, "insetTop": editor.topInset,
            "offset": editor.textView.contentOffset.y, "images": editor.imageStates,
            "placeholder": editor.overlays["p"] != nil, "sheet": editor.presentedSheet?.text.text ?? NSNull(),
            "typeahead": editor.typeahead.map { ["trigger": $0.trigger, "query": $0.query] } ?? NSNull(),
            "timings": timings, "atoms": blocks().map { $0.atoms.map { ["type": $0.type, "attrs": $0.attrs.mapValues(\.any)] } },
            // The caret's bottom and the keyboard's top, in the window.
            "caretBottom": caretBottom(), "keyboardTop": keyboard.isNull ? NSNull() : keyboard.minY,
        ]
    }

    // Types by itself, a key every 20 ms, for a probe that keeps JavaScript busy meanwhile.
    private func typeLater(_ text: String) {
        var left = Array(text)
        var slowest = 0.0
        timings["typedAt"] = nil
        Timer.scheduledTimer(withTimeInterval: 0.02, repeats: true) { [weak self] timer in
            guard let self, !left.isEmpty else { return timer.invalidate() }
            let start = CFAbsoluteTimeGetCurrent()
            self.editor.press(String(left.removeFirst()))
            slowest = max(slowest, (CFAbsoluteTimeGetCurrent() - start) * 1000)
            guard left.isEmpty else { return }
            self.timings["typedAt"] = Date().timeIntervalSince1970 * 1000
            self.timings["typedSlowestMs"] = slowest
        }
    }

    private func caretBottom() -> Any {
        let textView = editor.textView
        guard let window, let end = textView.selectedTextRange?.end else { return NSNull() }
        return textView.convert(textView.caretRect(for: end), to: window).maxY
    }

    private var told: NSDictionary?

    // Only when it changed: JavaScript has nothing to do for most keys.
    private func state() {
        guard let format = editor.format else { return }
        let state: [String: Any] = [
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
        ]
        guard told?.isEqual(to: state) != true else { return }
        told = state as NSDictionary
        onState(state)
    }
}

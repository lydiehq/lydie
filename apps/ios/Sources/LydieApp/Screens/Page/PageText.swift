import LydieContracts
import LydieCore
import PlumeKit
import SwiftUI

// What the core says of a page's text (js/phone/texts.ts).
struct TextState: Decodable, Equatable {
    struct Inside: Decodable, Equatable, Identifiable { let id: String, title: String, icon: String?, collection: Bool, menu: String? }
    var shown = false
    var isLoading = true
    var editable = false
    var line: String?
    var canRetry = false
    var unsent = false
    var pages: [Inside] = []
    var menus: [LydieRowMenu] = []
    var takesPhotos = false
    // Open ones, said over the text.
    var comments = 0
    var canComment = false
}

// Where the caret is, for the bar over the keyboard.
struct TextFormat: Equatable {
    var marks: [String] = []
    // By the names of the block commands: "heading1", "taskList", "paragraph".
    var block = "paragraph"
    var canUndo = false, canRedo = false, canIndent = false, canOutdent = false

    init() {}
    init(_ format: FormatState) {
        marks = format.marks
        (canUndo, canRedo) = (format.canUndo, format.canRedo)
        (canIndent, canOutdent) = (format.can["indent"] ?? false, format.can["outdent"] ?? false)
        let wrappers: Set = ["taskList", "orderedList", "bulletList", "blockquote"]
        if let wrapper = format.containers.last(where: wrappers.contains) { block = wrapper } else if let kind = format.block {
            block = kind.type == "heading" ? "heading\(kind.attrs["level"]?.int ?? 1)" : kind.type
        }
    }
}

struct Suggestions: Decodable, Equatable {
    struct Row: Decodable, Equatable, Identifiable { let id: String, title: String, place: String?, command: String, args: JSONValue? }
    var rows: [Row]
    var hint: String?
}

// The text of one open page: its view, and the core's questions to it. The core holds it, by its number, until
// it has everything that was typed; a screen that goes only says so (`PageText.Open`).
@MainActor @Observable
final class PageText {
    enum Panel { case insert, block }

    private(set) var state = TextState()
    // Why it takes no more typing: it could not be saved.
    private(set) var trouble: String?
    private(set) var format = TextFormat()
    private(set) var isEditing = false
    private(set) var suggestions: Suggestions?
    // How far the page is scrolled, by steps: whether its title has gone under the bar.
    private(set) var isTitleGone = false
    @ObservationIgnored var titleGoneAt: CGFloat = 48
    var panel: Panel? {
        didSet {
            guard panel != oldValue else { return }
            editor.panel = panel.map { surface.panel($0) }
        }
    }

    @ObservationIgnored let page: String
    @ObservationIgnored let isHosted: Bool
    @ObservationIgnored private(set) var surface: PageSurface!
    @ObservationIgnored private(set) var editor: PlumeEditor
    @ObservationIgnored private(set) var find: PageFind!
    // What only the app can do.
    @ObservationIgnored var openLink: ((_ type: String, _ attrs: JSONValue) -> Void)?
    @ObservationIgnored var failed: ((String) -> Void)?
    @ObservationIgnored var addPhoto: ((Photos.Source) -> Void)?
    @ObservationIgnored var pasteImages: (([URL]) -> Void)?
    // The sheet of comments, with this thread, or for a new one about what is selected.
    // Nil where no page can be made inside this one.
    var newPageInside: (() -> Void)?
    @ObservationIgnored var openComments: ((_ thread: String?) -> Void)?
    @ObservationIgnored let core: Core
    @ObservationIgnored let number: Int
    @ObservationIgnored private var typeahead: Typeahead?
    // The commented passages as the core knows them, and those that are not in the text.
    @ObservationIgnored private var comments: [[String: Any]] = []
    @ObservationIgnored private var unplaced: [String]?
    // The blocks this person has written in since the passages there were last told of.
    @ObservationIgnored private var written: Set<String> = []
    @ObservationIgnored private var writtenTimer: Timer?
    @ObservationIgnored private var isDirty = false
    @ObservationIgnored private var dirtySince = 0.0
    @ObservationIgnored private var timer: Timer?
    // A hosted page's editors, by the core's number of the replica in each.
    @ObservationIgnored private var replicas: [Int: PlumeEditor] = [:]
    @ObservationIgnored private var hasBeenUsed = false
    // What the engine was last told of the caret being here. Not `isEditing`, which the bar follows and which
    // changes first; and each opening of a hosted page begins anew, without one.
    @ObservationIgnored private var hasToldCaret = false
    // By a sheet, under which the text keeps its caret.
    @ObservationIgnored var isCovered = false { didSet { tellCaret() } }

    @ObservationIgnored private var observers: [any NSObjectProtocol] = []

    private static var open: [Int: PageText] = [:]
    private static var last = 0
    // The app is not in front: nobody is at any caret.
    static var isAway = false { didSet { open.values.forEach { $0.tellCaret() } } }
    #if DEBUG || HARNESS
    static func shown(_ page: String) -> PageText? { open.values.first { $0.page == page } }
    #endif

    // A page's text for as long as this is held.
    @MainActor final class Open {
        let text: PageText
        init(_ page: String, isHosted: Bool, core: Core) { text = PageText(page, isHosted: isHosted, core: core) }
        deinit {
            let text = text
            DispatchQueue.main.async { MainActor.assumeIsolated { text.leaves("removed") } }
        }
    }

    private init(_ page: String, isHosted: Bool, core: Core) {
        (self.page, self.isHosted, self.core) = (page, isHosted, core)
        Self.last += 1
        number = Self.last
        editor = PlumeEditor(engine: Engines.take(isHosted: isHosted))
        surface = PageSurface(self)
        find = PageFind(self)
        Self.open[number] = self
        use(editor)
        core.listen("text \(number)") { json in
            guard let next = try? JSONDecoder().decode(TextState.self, from: Data(json.utf8)) else { return }
            DispatchQueue.main.async { MainActor.assumeIsolated { [weak self] in self?.take(next) } }
        }
        core.listen("text \(number) error") { json in
            let message = (try? JSONDecoder().decode(String.self, from: Data(json.utf8))) ?? json
            DispatchQueue.main.async { MainActor.assumeIsolated { [weak self] in self?.failed?(message) } }
        }
        send("openText", ["page": .string(page)])
        observers = [UITextView.textDidBeginEditingNotification, UITextView.textDidEndEditingNotification].map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                guard let view = note.object as? UITextView else { return }
                MainActor.assumeIsolated { self?.editingChanged(view) }
            }
        }
    }

    // Never where nothing would take what is typed: after the core has let go of it, or the engine of us.
    private var mayEdit: Bool { state.editable && trouble == nil && Self.open[number] === self }

    private func take(_ next: TextState) {
        state = next
        editor.isEditable = mayEdit
        editor.onPasteImages = next.takesPhotos ? { [weak self] in self?.pasteImages?($0) } : nil
        editor.onComment = !next.canComment ? nil : { [weak self] quote in
            guard let self, let data = try? JSONSerialization.data(withJSONObject: quote.any), let draft = try? JSONDecoder().decode(JSONValue.self, from: data) else { return }
            send("textDraft", ["quote": draft])
            openComments?(nil)
        }
        editor.placeholder = next.isLoading || next.editable ? Self.placeholder : nil
        editor.accessory = next.editable ? surface.bar : nil
        if !next.shown, !next.isLoading, hasBeenUsed { empty() }
        surface.setNeedsLayout()
    }
    private static let placeholder = "Write something, or type / for blocks"

    // MARK: The view

    private func use(_ editor: PlumeEditor) {
        self.editor = editor
        hasToldCaret = false
        editor.opensInSteps = true
        editor.imageScope = page
        editor.placeholder = Self.placeholder
        editor.isEditable = mayEdit
        editor.textView.backgroundColor = .clear
        editor.onChange = { [weak self] in self?.follow() }
        editor.onDocumentChange = { [weak self] in self?.changed() }
        editor.onOpenComment = { [weak self] in self?.openComments?($0) }
        editor.onScroll = { [weak self] _ in self?.scrolled() }
        editor.onOpenLink = { [weak self] type, attrs in
            guard let self, let json = try? JSONSerialization.data(withJSONObject: attrs.mapValues(\.any)), let value = try? JSONDecoder().decode(JSONValue.self, from: json)
            else { return }
            openLink?(type, value)
        }
        editor.onRequest = { [weak editor] name, payload in if name == "editLink" { editor?.openLinkEditor(href: payload["href"]?.string) } }
        // "/" is only a slash: the bar over the keyboard has what a menu would offer.
        editor.typeaheadTriggers = ["[["]
        editor.onTypeahead = { [weak self] in self?.typing($0) }
        editor.onFind = { [weak self] in self?.find.told($0) }
        editor.onFindAsked = { [weak self] in self?.find.show() }
        editor.resolveImage = { [weak self] src, fresh, done in
            guard let self else { return done(.missing) }
            let (core, page) = (core, page)
            Task {
                switch await core.image(page: page, src: src, fresh: fresh) {
                case .url(let url): done(.url(url))
                case .missing: done(.missing)
                case .later: done(.later)
                }
            }
        }
        editor.onError = { [weak self, weak editor] message in
            guard let self, let editor else { return }
            #if DEBUG || HARNESS
            NSLog("editor: %@", message)
            #endif
            if let replica = replicas.first(where: { $0.value === editor })?.key {
                send("textFailed", ["replica": .number(Double(replica)), "message": .string(message)])
            }
        }
        surface.show(editor)
        follow()
    }

    // The text that was here is gone.
    private func empty() {
        hasBeenUsed = false
        panel = nil
        use(PlumeEditor(engine: Engines.take(isHosted: isHosted)))
    }

    private func follow() {
        if let now = editor.format.map(TextFormat.init), now != format { format = now }
        if isEditing != editor.isEditing { isEditing = editor.isEditing }
    }
    private func editingChanged(_ view: UITextView) {
        guard editor.owns(view) else { return }
        // From the text into one of its cells is no end.
        DispatchQueue.main.async { [self] in
            follow()
            tellCaret()
            if !isEditing {
                panel = nil
                report()
            }
        }
    }
    // The others see this person's caret while it is in the text, and that is what they look at.
    private func tellCaret() {
        let isHere = editor.isEditing && !isCovered && !Self.isAway
        guard isHere != hasToldCaret else { return }
        hasToldCaret = isHere
        editor.setFocused(isHere)
    }
    func scrolled() {
        surface.follow()
        let isGone = surface.scrolled > titleGoneAt
        if isGone != isTitleGone { isTitleGone = isGone }
    }

    // MARK: What the tools do

    func focus() { editor.focus() }
    func scrollToTop() { editor.textView.setContentOffset(CGPoint(x: 0, y: -editor.textView.adjustedContentInset.top), animated: true) }
    func run(_ command: String, _ args: JSONValue? = nil) {
        switch command {
        case "blur": editor.blur()
        // It selects the block and deletes that.
        case "deleteBlock": _ = editor.deleteBlock()
        default:
            if command.hasPrefix("heading"), let level = Int(command.dropFirst(7)) { _ = editor.command("heading", args: ["level": level]) } else {
                _ = editor.command(command, args: args?.any)
            }
        }
    }
    func insert(_ words: String) { editor.insert(words) }
    // Links are found by typing only in the text around tables.
    var takesLinks: Bool { !editor.isInCell }
    func retry() { send("retryText") }
    func words() async -> String { (try? await core.call("textWords", ["text": number], as: String.self)) ?? "" }

    private func typing(_ next: Typeahead?) {
        typeahead = next
        guard let next else { return suggestions = nil }
        struct Ask: Encodable { let text: Int, trigger: String, query: String }
        Task {
            let found = try? await core.call("suggest", Ask(text: number, trigger: next.trigger, query: next.query), as: Suggestions.self)
            // Typed on since.
            if typeahead == next, let found { suggestions = found }
        }
    }
    func pick(_ row: Suggestions.Row) {
        guard let typeahead else { return }
        editor.complete(typeahead, command: row.command, args: row.args?.any as? [String: Any])
    }

    // MARK: The core's questions

    // "slides", "covered" or "removed" (packages/host/src/page-text.ts).
    func leaves(_ how: String) { send("leaveText", ["how": .string(how)]) }

    private func send(_ name: String, _ more: [String: JSONValue] = [:]) {
        let input = JSONValue.object(more.merging(["text": .number(Double(number))]) { $1 })
        guard let json = try? JSONEncoder().encode(input) else { return }
        core.send(name, String(decoding: json, as: UTF8.self))
    }

    // A page on this phone tells what was typed a moment after; of a hosted one the core heard each letter.
    // Somebody who types on without a pause is not waited for longer than a second.
    private func changed() {
        guard editor.isEditable else { return }
        if isHosted { return follow(edit: editor.selection?.head.block) }
        let now = CACurrentMediaTime()
        if !isDirty { dirtySince = now }
        isDirty = true
        timer?.invalidate()
        let next = Timer(timeInterval: min(0.4, max(0, dirtySince + 1 - now)), repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.report() } }
        // Also while a finger scrolls, when the default mode stands still.
        RunLoop.main.add(next, forMode: .common)
        timer = next
    }
    private func report() {
        guard let changes = changes() else { return }
        send("textChanged", ["changes": .string(changes)])
    }
    // The text of a commented passage was edited: its comment is kept on it.
    private func follow(edit block: String?) {
        guard !comments.isEmpty, let block else { return }
        written.insert(block)
        writtenTimer?.invalidate()
        writtenTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.tellPassages() } }
    }
    private func tellPassages() {
        let passages = editor.commented(in: written).mapValues(\.any)
        written = []
        guard !passages.isEmpty, let json = try? JSONSerialization.data(withJSONObject: passages), let told = try? JSONDecoder().decode(JSONValue.self, from: json) else { return }
        send("textPassages", ["passages": told])
    }
    // Marks the commented passages, once there is a text to find them in.
    private func placeComments() {
        guard replicas.values.contains(where: { $0 === editor }) else { return }
        let missing = editor.decorate(group: "comments", comments)
        guard missing != unplaced else { return }
        unplaced = missing
        send("textUnplaced", ["threads": .array(missing.map(JSONValue.string))])
    }
    // The app may be on its way to the background, where it has little time.
    static func reportAll() { open.values.forEach { $0.report() } }
    // Told once.
    private func changes() -> String? {
        timer?.invalidate()
        guard !isHosted else { return nil }
        editor.flush()
        guard isDirty else { return nil }
        #if DEBUG || HARNESS
        let said = Self.breaks == nil ? editor.engine.changes() : nil
        #else
        let said = editor.engine.changes()
        #endif
        if let said {
            isDirty = false
            return said
        }
        guard document() != nil else {
            if trouble == nil {
                trouble = "What you wrote last could not be saved. Copy it, then go back and open the page again."
                editor.isEditable = false
                failed?("The editor stopped working: \(editor.engine.failure ?? "unknown")")
            }
            return nil
        }
        // The core asks for all of it where the changes do not fit, as these never do (plume-session.ts).
        isDirty = false
        return #"{"replacements":[],"count":-1}"#
    }

    private func document() -> String? {
        #if DEBUG || HARNESS
        if Self.breaks == .everything { return nil }
        #endif
        return editor.engine.document()
    }
    #if DEBUG || HARNESS
    // An engine that fails, for the tests.
    enum Broken { case changes, everything }
    static var breaks: Broken?
    #endif

    static func provide(to core: Core) {
        for name in ["load", "flush", "document", "close", "yjs", "embed", "comments"] {
            core.provide("text.\(name)") { json in try await answer(name, json) }
        }
    }
    private static func answer(_ name: String, _ json: String) throws -> String {
        guard let input = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any], let number = input["text"] as? Int, let text = open[number]
        else { throw CoreError(message: "no page's text is open under this number") }
        let answer = try text.answer(name, input)
        return String(decoding: try JSONSerialization.data(withJSONObject: answer, options: .fragmentsAllowed), as: UTF8.self)
    }
    private func answer(_ name: String, _ input: [String: Any]) throws -> Any {
        switch name {
        case "load":
            // What is being typed wins.
            let changes = changes()
            guard changes == nil, !isDirty, editor.textView.markedTextRange == nil else { return ["loaded": false, "changes": changes ?? NSNull()] as [String: Any] }
            editor.load(json: input["json"] as? String)
            hasBeenUsed = true
            return ["loaded": true, "changes": NSNull()] as [String: Any]
        case "flush": return changes() ?? NSNull()
        case "document": return document() ?? NSNull()
        // Photos that are stored now. False: the page no longer takes them.
        case "embed": return editor.isEditable && editor.command("insertEmbeds", args: ["targets": input["targets"] ?? []])
        case "comments":
            comments = input["decorations"] as? [[String: Any]] ?? []
            placeComments()
            return NSNull()
        case "close":
            core.listen("text \(number)", nil)
            core.listen("text \(number) error", nil)
            observers.forEach(NotificationCenter.default.removeObserver)
            observers = []
            Self.open[number] = nil
            // Its screen can still be there, when the workspace could not be left.
            editor.isEditable = false
            return NSNull()
        default: return try shared(input["call"] as? String ?? "", input["replica"] as? Int ?? 0, input)
        }
    }

    private func shared(_ call: String, _ replica: Int, _ input: [String: Any]) throws -> Any {
        if call == "open" {
            if hasBeenUsed { empty() }
            hasBeenUsed = true
            replicas[replica] = editor
            editor.engine.onShared = { [weak self] output in
                guard let json = try? JSONSerialization.data(withJSONObject: output.json), let answer = try? JSONDecoder().decode(JSONValue.self, from: json) else { return }
                self?.send("textReceived", ["replica": .number(Double(replica)), "answer": answer])
            }
            defer { Engines.prepare(isHosted: true) }
            let opened = try editor.openShared(input["config"] as? [String: Any] ?? [:]).json
            unplaced = nil
            placeComments()
            // The caret can be in the text already; after the core has this answer, and knows the replica.
            hasToldCaret = false
            DispatchQueue.main.async { [weak self] in self?.tellCaret() }
            return opened
        }
        guard let editor = replicas[replica] else { throw CoreError(message: "no replica \(replica) is open") }
        switch call {
        case "applyUpdates":
            let answer = try editor.shared(call, String(decoding: JSONSerialization.data(withJSONObject: input["updates"] ?? []), as: UTF8.self)).json
            // The text of one may just have come.
            if unplaced?.isEmpty == false { placeComments() }
            return answer
        case "applyAwareness": return try editor.shared(call, input["update"] as? String).json
        case "tick": return try editor.shared(call).json
        case "stateVector": return try editor.engine.stateVector()
        case "state":
            editor.flush()
            return try editor.engine.state(vector: input["vector"] as? String ?? "")
        default:
            replicas[replica] = nil
            return try editor.closeShared().json
        }
    }
}

// The editor's engines: a script of 400 KB each, evaluated before the page that needs it.
@MainActor
enum Engines {
    private static var spare: [Bool: Engine] = [:]
    private static var preparing: Set<Bool> = []

    private static func make(_ isHosted: Bool) -> Engine {
        let url = Bundle.main.url(forResource: isHosted ? "editor-hosted" : "editor-local", withExtension: "js")!
        return Engine(script: (try? String(contentsOf: url, encoding: .utf8)) ?? "", name: isHosted ? "PlumeHosted" : "Plume")
    }
    // The theme's own greys behind and beside the text.
    private static let colors: Void = {
        var colors = PlumeColors()
        colors.text = UIColor(Ink.text)
        colors.secondary = UIColor(Ink.secondary)
        colors.tertiary = UIColor(Ink.tertiary)
        colors.line = UIColor(Ink.border)
        colors.bar = UIColor(WebTheme.Colors.gray300)
        colors.fill = UIColor(Ink.pressed)
        colors.header = UIColor(Ink.sunken)
        colors.card = UIColor(Ink.elevated)
        colors.sheet = UIColor(Ink.surface)
        colors.checked = UIColor(Ink.text)
        colors.box = UIColor(Ink.surface)
        colors.boxEdge = UIColor(Ink.outline)
        PlumeColors.current = colors
    }()
    static func take(isHosted: Bool) -> Engine {
        _ = colors
        defer { prepare(isHosted: isHosted) }
        return spare.removeValue(forKey: isHosted) ?? make(isHosted)
    }
    static func prepare(isHosted: Bool) {
        guard spare[isHosted] == nil, preparing.insert(isHosted).inserted else { return }
        let engine = make(isHosted)
        engine.prepare {
            preparing.remove(isHosted)
            spare[isHosted] = engine
        }
    }
}

enum ImageAddress { case url(URL), missing, later }
extension Core {
    func image(page: String, src: String, fresh: Bool = false) async -> ImageAddress {
        struct Ask: Encodable { let documentId: String, src: String, fresh: Bool }
        struct Answer: Decodable { let kind: String, url: String? }
        guard let answer = try? await call("resolveImage", Ask(documentId: page, src: src, fresh: fresh), as: Answer.self) else { return .later }
        return switch answer.kind {
        case "url": answer.url.flatMap(URL.init(string:)).map(ImageAddress.url) ?? .missing
        case "later": .later
        default: .missing
        }
    }
}

extension JSONValue {
    var any: Any {
        switch self {
        case .object(let fields): fields.mapValues(\.any)
        case .array(let items): items.map(\.any)
        case .string(let text): text
        case .number(let number): number == number.rounded() ? Int(number) as Any : number
        case .bool(let bool): bool
        case .null: NSNull()
        }
    }
}

import UIKit
import UniformTypeIdentifiers

// The adapter: one UITextView holding the whole document, blocks separated by "\n".
// The text view changes text inside a block by itself and the adapter reports what the text
// storage became. Anything that crosses a block is refused where UIKit asks first, and
// reconciled from the text storage where it does not.
public final class PlumeEditor: NSObject, UITextViewDelegate, NSTextStorageDelegate, UIGestureRecognizerDelegate {
    public let textView: PlumeTextView
    // Another one (`use`) for a page of another kind.
    public private(set) var engine: Engine
    public private(set) var blocks: [Block] = []
    private var lengths: [Int] = []
    // Where each block begins in the text view; right below `startsValid`, worked out on demand.
    private var starts: [Int] = []
    private var startsValid = 0
    // Block keys to indices; right below `keysValid`, and checked against `blocks` on every read.
    private var keys: [String: Int] = [:]
    private var keysValid = 0
    public private(set) var selection: SelectionRange?
    public private(set) var format: FormatState?
    private var applying = false
    private var composing = false
    private var deferred = Set<String>()
    private var restyleAfterComposition = false
    private var pending: [(location: Int, oldLength: Int, text: String)] = []
    private var flushScheduled = false
    private var selectedAtTouch = false
    private var laidOutHeight: CGFloat = 0
    private var headPan: HeadPan?
    private var contentHeight: CGFloat = 0
    // Whether the text view's tint is clear (no caret or highlight). Kept here: with Increase
    // Contrast, `tintColor` answers an adjusted colour, never `.clear`.
    public private(set) var caretHidden = false
    // The last update named an input rule (`ruled`): the next Backspace goes to the engine,
    // which takes the rule back.
    private var afterRule = false
    // Where the text view just deleted text itself, and the marks text typed there takes.
    private var carried: (block: String, offset: Int, marks: [MarkValue])?
    // The object whose one character is selected: drawn with a ring.
    private(set) weak var selectedObject: PlumeAttachment?
    private(set) var styles: Styles {
        didSet { styles.reserve = { [unowned self] key in self.gridHeights[key] ?? 0 } }
    }
    // What each grid table's view measured, by the table container's key.
    private var gridHeights: [String: CGFloat] = [:]
    // The block whose cell text view has the keyboard, when a grid cell is being edited.
    public private(set) var activeCell: String?
    // The one text view that edits a grid cell, moved to the cell being edited.
    private var cellEditorView: CellTextView?
    private lazy var cellDelegate = CellEditorDelegate(editor: self)
    var cellEditor: CellTextView {
        if let cellEditorView { return cellEditorView }
        let view = CellTextView(frame: .zero, textContainer: nil)
        view.editor = self
        view.delegate = cellDelegate
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.inputAccessoryView = textView.inputAccessoryView
        view.inputView = panel
        view.isEditable = textView.isEditable
        view.smartInsertDeleteType = .no
        Self.withoutInlinePredictions(view)
        cellEditorView = view
        return view
    }
    // The cell block the cell editor is on, if any.
    var boundCell: String? { cellEditorView.flatMap { $0.key.isEmpty ? nil : $0.key } }
    private(set) lazy var decorations = Decorations(editor: self)
    // After anything the toolbar shows may have changed.
    public var onChange: (() -> Void)?
    // After the document changed, from the keyboard or from a command.
    public var onDocumentChange: (() -> Void)?
    // Also when the text grew or shrank, which moves its end.
    public var onScroll: ((CGFloat) -> Void)?
    // Where the text ends, in the text view's content.
    public var textEnd: CGFloat { textView.contentSize.height - textView.textContainerInset.bottom }
    // A tap on a link: an inline object's node type and attrs, or "link" and the mark's attrs.
    public var onOpenLink: ((_ type: String, _ attrs: [String: JSON]) -> Void)?
    // What a command asks of the host by name: "editLink" (Mod-k) with the link's href.
    public var onRequest: ((_ name: String, _ payload: JSON) -> Void)?
    // The engine threw. The view stays as it was; the next intent finds out whether the engine
    // is still in step (if not, it answers with the whole document).
    public var onError: ((String) -> Void)?
    // "Comment" in the edit menu, with the selected passage as `Engine.quote` gives it. Without it the menu has no
    // such item.
    public var onComment: ((JSON) -> Void)?
    // A tap on a decoration of the group "comments", with its id. Without it the tap places the caret.
    public var onOpenComment: ((String) -> Void)?
    // An unfinished `[[query` or `/query` before the caret, as the person types; nil when it ends.
    public var onTypeahead: ((Typeahead?) -> Void)?
    // How a find is going, each time that changes; nil once there is none.
    public var onFind: ((FindStatus?) -> Void)?
    // Mod-f in the page. Without it the key is UIKit's.
    public var onFindAsked: (() -> Void)?
    // Images pasted, as files that are the app's from then on. Without it images are not pasted.
    public var onPasteImages: (([URL]) -> Void)?
    public private(set) var typeahead: Typeahead?
    // What offers something while it is typed. An embedder leaves out what it has another way for.
    public var typeaheadTriggers: Set<String> = ["[[", "/"]
    // Shown on an empty page, in its first line, and on the empty line being typed in. The engine is told
    // as a page opens.
    public var placeholder: String? {
        didSet { decorations.invalidate() }
    }
    let images = ImageLoader()
    // Where an image's `src` is loaded from, answered on the main thread, now or later. Until then,
    // and when there is none, its alt text shows. Asked again when the image scrolls back or the page
    // is opened again, and at once with `fresh` when the address it gave did not load.
    public var resolveImage: (_ src: String, _ fresh: Bool, _ done: @escaping (ImageSource) -> Void) -> Void {
        get { images.resolve }
        set { images.resolve = newValue }
    }
    // The page the images are in, set before it is loaded.
    public var imageScope: String {
        get { images.scope }
        set { images.scope = newValue }
    }
    // Every image any editor loaded, in memory and on disk: at sign-out.
    public static func clearImages() { ImageStore.shared.clear() }
    // Whether the page can be changed: its text, its cells and its checkboxes.
    public var isEditable: Bool = true {
        didSet { followEngine() }
    }

    // Nothing is editable before a page is open, and a shared one can turn read-only with any answer.
    private func followEngine() {
        let editable = isEditable && engine.takesEdits && !blocks.isEmpty
        if textView.isEditable != editable { textView.isEditable = editable }
        if let cellEditorView, cellEditorView.isEditable != editable { cellEditorView.isEditable = editable }
    }
    public var hasSelection: Bool { textView.selectedRange.length > 0 || (activeCellView()?.selectedRange.length ?? 0) > 0 }
    // The keyboard is in the page: its text or one of its grid's cells.
    public var isEditing: Bool { textView.isFirstResponder || activeCellView() != nil }

    // Whether a text view is this editor's: the main one or a grid cell's.
    public func owns(_ view: UITextView) -> Bool {
        view === textView || ((view as? CellTextView)?.editor === self)
    }

    // The engine's last answer, and the requests of every answer since `requests` was emptied.
    public private(set) var lastUpdate: Update?
    public var requests: [Request] = []
    public var isComposing: Bool { composing }

    public private(set) var resyncs = 0
    public private(set) var patchesApplied = 0
    public private(set) var quietEdits = 0
    public private(set) var edits = 0
    public private(set) var openEngineMs = 0.0
    public private(set) var openViewMs = 0.0

    public init(engine: Engine) {
        self.engine = engine
        textView = PlumeTextView(usingTextLayoutManager: true)
        styles = Styles(traits: textView.traitCollection)
        super.init()
        styles.reserve = { [unowned self] key in self.gridHeights[key] ?? 0 }
        textView.delegate = self
        textView.textStorage.delegate = self
        textView.engineUndo.editor = self
        textView.textContainerInset = UIEdgeInsets(top: 16, left: 16, bottom: 40, right: 16)
        // The engine deletes what is selected and nothing else, as the web does.
        textView.smartInsertDeleteType = .no
        Self.withoutInlinePredictions(textView)
        textView.alwaysBounceVertical = true
        textView.keyboardDismissMode = .interactive
        textView.hasDocument = { [weak self] in self?.blocks.isEmpty == false }
        textView.onBackspaceAtStart = { [weak self] in
            guard let self else { return }
            self.syncSelection()
            self.send(["type": "delete", "direction": "backward", "unit": "character"])
        }
        textView.onLayout = { [weak self] in
            guard let self else { return }
            self.decorations.layout()
            if self.textView.contentSize.height != self.contentHeight {
                self.contentHeight = self.textView.contentSize.height
                self.onScroll?(self.textView.contentOffset.y)
            }
            // The keyboard came or went: UIKit keeps its own caret in view, not a cell's.
            let height = self.textView.bounds.height
            if height != self.laidOutHeight {
                self.laidOutHeight = height
                if let cell = self.activeCellView() { self.reveal(cell) }
            }
        }
        textView.onSelectAll = { [weak self] in self?.finishOpening() }
        // An input method asks no delegate. On selected blocks its letters do nothing, as others.
        textView.onCompose = { [weak self] text in
            guard let self, !applying, let selection, selection.blocks else { return true }
            send(["type": "edit", "from": selection.anchor.json, "to": selection.head.json, "text": text, "applied": false])
            return false
        }
        textView.onKey = { [weak self] name in self?.hardwareKey(name) ?? false }
        textView.takesImages = { [weak self] in self?.onPasteImages != nil }
        textView.onPaste = { [weak self] in self?.pasteFromPasteboard() }
        textView.onCopy = { [weak self] cut in self?.copy(cut: cut) }
        textView.onFormat = { [weak self] name in self?.command(name) }
        textView.onContentSize = { [weak self] in self?.restyleAll() }
        textView.onAccessibilityActions = { [weak self] in self?.accessibilityActions() ?? [] }
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.delegate = self
        tap.cancelsTouchesInView = false
        textView.addGestureRecognizer(tap)
        followEngine()
    }

    public func load(doc: Any?) {
        load(json: doc.map { String(data: try! JSONSerialization.data(withJSONObject: $0), encoding: .utf8)! })
    }

    // `json` is the document as ProseMirror JSON.
    public func load(json: String?) {
        var start = CFAbsoluteTimeGetCurrent()
        let snapshot = engine.open(json: json, first: opensInSteps ? Self.firstBlocks : nil, placeholder: placeholder)
        openEngineMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
        start = CFAbsoluteTimeGetCurrent()
        show(snapshot)
        openViewMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
    }

    // MARK: Opening in steps

    // Whether a page shows its first screen before the rest is there.
    public var opensInSteps = false
    // More than a screen of one-line blocks.
    static let firstBlocks = 60
    // About what fits a frame on a phone, without a JIT.
    static let nextBlocks = 120
    // Whether every block is here.
    public private(set) var isWhole = true
    private var opening = 0

    // The next blocks, a turn of the run loop at a time so that touches and frames come between. A key
    // needs no wait: the engine answers it with all the rest.
    private func openMore() {
        guard !isWhole else { return }
        let page = opening
        RunLoop.main.perform(inModes: [.common]) { [weak self] in
            guard let self, page == self.opening, !self.isWhole else { return }
            self.apply(self.engine.more(Self.nextBlocks), setSelection: false, isOpening: true)
            self.openMore()
        }
    }

    public func finishOpening() {
        if !isWhole { apply(engine.more(), setSelection: false, isOpening: true) }
    }

    // MARK: Find

    public private(set) var findStatus: FindStatus? {
        didSet { if findStatus != oldValue { onFind?(findStatus) } }
    }

    // { query }, { step: 1 | -1 } or { close: true, select? }; the current match is scrolled to.
    public func find(_ request: [String: Any]) {
        apply(engine.find(request), setSelection: true)
        guard let at = findStatus?.at, let from = offset(at.anchor), let to = offset(at.head) else { return }
        textView.scrollRangeToVisible(NSRange(location: min(from, to), length: abs(to - from)))
    }

    // MARK: The keyboard

    // Over the keyboard, of the page's text and its cells alike.
    public var accessory: UIView? {
        didSet {
            textView.inputAccessoryView = accessory
            cellEditorView?.inputAccessoryView = accessory
            if accessory !== oldValue { reloadInput() }
        }
    }
    // In the keyboard's place: the caret stays where it is.
    public var panel: UIView? {
        didSet {
            guard panel !== oldValue else { return }
            textView.inputView = panel
            cellEditorView?.inputView = panel
            reloadInput()
        }
    }
    private func reloadInput() {
        let views: [UIView?] = [textView, cellEditorView]
        for view in views where view?.isFirstResponder == true { view?.reloadInputViews() }
    }

    // Until when a page that opens gets the keyboard, which was asked for before it was there.
    private var focusBefore: Date?

    // The keyboard in the page's text, once there is a page.
    public func focus() {
        if blocks.isEmpty { focusBefore = Date().addingTimeInterval(5) } else { textView.becomeFirstResponder() }
    }

    public func blur() {
        focusBefore = nil
        textView.resignFirstResponder()
    }

    private func focusIfAsked() {
        guard let before = focusBefore, !blocks.isEmpty else { return }
        focusBefore = nil
        // Whoever has the keyboard by now is being typed in.
        guard Date() < before, textView.isEditable, let window = textView.window, Self.firstResponder(in: window) == nil else { return }
        textView.becomeFirstResponder()
    }

    private static func firstResponder(in view: UIView) -> UIView? {
        if view.isFirstResponder { return view }
        for subview in view.subviews { if let found = firstResponder(in: subview) { return found } }
        return nil
    }

    // MARK: Shared pages

    public func use(_ engine: Engine) {
        self.engine = engine
        followEngine()
    }

    public func openShared(_ config: [String: Any]) throws -> SharedOutput {
        var config = config
        config["focused"] = isEditing
        if opensInSteps { config["first"] = Self.firstBlocks }
        if let placeholder { config["placeholder"] = placeholder }
        // Also when it does not open, which leaves nothing to edit.
        defer { followEngine() }
        var start = CFAbsoluteTimeGetCurrent()
        let (snapshot, output) = try engine.openShared(config)
        openEngineMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
        start = CFAbsoluteTimeGetCurrent()
        show(snapshot)
        openViewMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
        return output
    }

    // Something the others did, or the clock: `Engine.shared`. What was typed and not reported yet
    // goes first, or the engine would answer to a text the view no longer has.
    public func shared(_ call: String, _ argument: String? = nil) throws -> SharedOutput {
        if !pending.isEmpty { flush() }
        let (update, output) = try engine.shared(call, argument)
        // The keyboard remembers the words around the caret, and would correct one that is no longer there.
        let isOther = update.reset != nil || update.patches.contains { $0.text != nil || $0.whole == true || $0.type == "splice" }
        let keyboard = isOther && textView.isFirstResponder && textView.markedTextRange == nil ? textView.inputDelegate : nil
        keyboard?.textWillChange(textView)
        apply(update, setSelection: true)
        keyboard?.textDidChange(textView)
        return output
    }

    public func closeShared() throws -> SharedOutput {
        if !pending.isEmpty { flush() }
        let output = try engine.closeShared()
        followEngine()
        return output
    }

    // The text or one of its cells began or ended being edited.
    public func setFocused(_ focused: Bool) {
        guard let update = engine.setFocused(focused) else { return }
        apply(update, setSelection: false)
    }

    private func reportFailure() {
        guard let failure = engine.failure else { return }
        engine.failure = nil
        onError?(failure)
    }

    private func show(_ snapshot: Snapshot) {
        selection = snapshot.selection
        format = snapshot.format
        findStatus = nil
        applying = true
        replaceAll(snapshot.blocks)
        // A page that begins with an object opens with it selected.
        if let selection, isObject(selection), let at = offset(selection.anchor) {
            textView.selectedRange = NSRange(location: at, length: 1)
        }
        applying = false
        noteObjectSelection()
        pending = []
        deferred = []
        opening += 1
        isWhole = !snapshot.more
        openMore()
        reportFailure()
        followEngine()
        focusIfAsked()
        noteTypeahead()
        onChange?()
    }

    private func replaceAll(_ next: [Block]) {
        blocks = next
        lengths = blocks.map(\.length)
        starts = Array(repeating: 0, count: blocks.count)
        startsValid = 0
        keys = [:]
        keys.reserveCapacity(blocks.count)
        keysValid = 0
        textView.textStorage.setAttributedString(whole())
        makeRoomForFirst()
        decorations.removeAll()
    }

    public static func url(_ src: String) -> URL? {
        if src.hasPrefix("/") { return URL(fileURLWithPath: src) }
        guard let url = URL(string: src), let scheme = url.scheme?.lowercased(),
            ["http", "https", "file"].contains(scheme)
        else { return nil }
        return url
    }

    // MARK: Commands from outside the text view

    // False when the engine did nothing with it.
    @discardableResult
    // `args`: an object, or the one argument by itself.
    public func command(_ name: String, args: Any? = nil) -> Bool {
        syncSelection()
        var intent: [String: Any] = ["type": "command", "name": name]
        if let args { intent["args"] = args }
        return send(intent).handled
    }

    // The block the caret is in, or those the selection covers, as their handles select them.
    @discardableResult
    public func deleteBlock() -> Bool {
        syncSelection()
        guard textView.isEditable, let selection else { return false }
        if selection.blocks != true {
            send(["type": "select", "anchor": selection.anchor.json, "head": selection.head.json, "blocks": true])
            // An image or a divider is selected as the object it is.
            guard let made = self.selection, made.blocks == true || isObject(made) else { return false }
        }
        return send(["type": "delete", "direction": "backward", "unit": "character"]).handled
    }

    // The engine maps the selection through a change from elsewhere: the view takes it, as text
    // inserted before the caret moves it.
    public func remote(_ text: String) {
        apply(engine.remote(text), setSelection: true)
    }

    // A collaborator's change as ProseMirror steps.
    public func transact(steps: String, undoable: Bool = true) {
        apply(engine.transact(steps: steps, undoable: undoable), setSelection: true)
    }

    @discardableResult
    public func send(_ intent: [String: Any], setSelection: Bool = true) -> Update {
        carried = nil
        let update = engine.dispatch(intent)
        apply(update, setSelection: setSelection)
        return update
    }

    // A hardware key, named as in the engine's keymap. False when the engine did nothing with
    // it, so the platform may.
    @discardableResult
    public func key(_ name: String) -> Bool {
        guard textView.markedTextRange == nil, textView.isEditable else { return false }
        syncSelection()
        return send(["type": "key", "key": name]).handled
    }

    // A key from a hardware keyboard: sent to the engine when "Keys an adapter sends" says so
    // (packages/plume/README.md, "Writing an adapter"). False leaves it to UIKit: not sent, or not
    // handled.
    @discardableResult
    public func hardwareKey(_ name: String) -> Bool {
        if asksForFind(name) { return true }
        guard wantsKey(name) else { return false }
        keysSent += 1
        return key(name)
    }

    func asksForFind(_ name: String) -> Bool {
        guard name == "Meta-f", let onFindAsked else { return false }
        onFindAsked()
        return true
    }

    // How many hardware keys went to the engine, for the self-test.
    public private(set) var keysSent = 0

    private func wantsKey(_ name: String) -> Bool {
        if selection?.blocks == true || name == "Escape" { return true }
        let parts = name.split(separator: "-")
        let modifiers = Set(parts.dropLast())
        let base = String(parts.last ?? "")
        if !modifiers.isDisjoint(with: ["Meta", "Ctrl", "Alt"]) { return true }
        if base == "Tab" || (base == "Enter" && !modifiers.isEmpty) { return true }
        // Delete at a block's end: the engine's (it joins items, removes an empty line); UIKit does
        // nothing at the end of the text.
        if base == "Delete" && modifiers.isEmpty, let selection, selection.anchor == selection.head,
            let index = index(selection.head.block), selection.head.offset == lengths[index]
        { return true }
        guard modifiers.isEmpty, base.hasPrefix("Arrow") else { return false }
        return arrowRule(base)
    }

    // The arrows the engine moves itself: past a fold block, and out of a code block or a selected
    // object that is the last of its container (it adds a line below).
    private func arrowRule(_ arrow: String) -> Bool {
        guard let selection, let index = index(selection.head.block) else { return false }
        let block = blocks[index]
        let object = block.kind == "atom" && selection.anchor.block == selection.head.block
        let caret = selection.anchor == selection.head
        guard caret || object else { return false }
        let range = textView.selectedRange
        // ArrowDown at the very end of any code block: the web's code block takes it out.
        if arrow == "ArrowDown", block.code, caret, selection.head.offset == lengths[index] { return true }
        if arrow == "ArrowDown" || arrow == "ArrowRight" {
            if !object {
                if arrow == "ArrowRight" && selection.head.offset != lengths[index] { return false }
                if arrow == "ArrowDown" && !sameLine(range.location, start(index) + lengths[index]) { return false }
            }
            let next = index + 1 < blocks.count ? blocks[index + 1] : nil
            if next?.type == "fold" { return true }
            return (block.code || object) && lastOfContainer(index)
        }
        guard caret, arrow == "ArrowUp" || arrow == "ArrowLeft" else { return false }
        if arrow == "ArrowLeft" && selection.head.offset != 0 { return false }
        if arrow == "ArrowUp" && !sameLine(range.location, start(index)) { return false }
        // Out of a code block that begins the page: the engine adds a line above.
        if arrow == "ArrowUp" && index == 0 && block.code { return true }
        return index > 0 && blocks[index - 1].type == "fold"
    }

    // No block after this one, inside the same containers, has exactly its containers.
    private func lastOfContainer(_ index: Int) -> Bool {
        let keys = blocks[index].containers.map(\.key)
        var next = index + 1
        while next < blocks.count {
            let other = blocks[next].containers.map(\.key)
            guard other.starts(with: keys) else { return true }
            if other == keys { return false }
            next += 1
        }
        return true
    }

    private func sameLine(_ a: Int, _ b: Int) -> Bool {
        guard let first = textView.position(from: textView.beginningOfDocument, offset: a),
            let second = textView.position(from: textView.beginningOfDocument, offset: b)
        else { return false }
        return abs(textView.caretRect(for: first).midY - textView.caretRect(for: second).midY) < 2
    }

    // Selects whole blocks, as a block's handle does.
    public func selectBlocks(_ first: Int, _ last: Int) {
        guard blocks.indices.contains(first), blocks.indices.contains(last) else { return }
        let anchor = Point(block: blocks[first].key, offset: 0)
        let head = Point(block: blocks[last].key, offset: lengths[last])
        send(["type": "select", "anchor": anchor.json, "head": head.json, "blocks": true])
    }

    // Plain text, as typed or dictated in.
    public func paste(_ text: String) {
        guard textView.isEditable, !text.isEmpty else { return }
        syncSelection()
        send(["type": "paste", "text": text])
    }

    static let fragmentType = "co.lydie.plume.fragment"
    // The pasteboard's change count after this view last copied: while it is the same, the
    // pasteboard holds that copy, whose fragment keeps everything.
    var copiedChange: Int?

    // The pasteboard, best first: what this view copied (its fragment), HTML (from Notes, Safari,
    // other apps), plain text. Images are the app's to store.
    public func pasteFromPasteboard(_ pasteboard: UIPasteboard = .general) {
        guard textView.isEditable else { return }
        if pasteboard.changeCount == copiedChange,
            let data = pasteboard.data(forPasteboardType: Self.fragmentType),
            let fragment = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        {
            syncSelection()
            send(["type": "paste", "fragment": fragment, "text": pasteboard.string ?? ""])
            return
        }
        if let onPasteImages {
            let images = pastedImages(pasteboard)
            if !images.isEmpty { return onPasteImages(images) }
        }
        let html = Self.html(on: pasteboard)
        if let html, !html.isEmpty {
            syncSelection()
            var intent: [String: Any] = ["type": "paste", "html": html]
            if let text = pasteboard.string { intent["text"] = text }
            send(intent)
            return
        }
        if let text = pasteboard.string { paste(text) }
    }

    // Plain text, HTML and the fragment, from the engine; plain text from the text view when the
    // engine's bundle cannot copy.
    public func copy(cut: Bool, to pasteboard: UIPasteboard = .general) {
        let range = textView.selectedRange
        guard range.length > 0 || selection?.blocks == true || selection?.cells == true else { return }
        syncSelection()
        if let copied = engine.copy(), let text = copied["text"] as? String {
            // UTF-8 plain text, which `string` reads: without it UIKit makes the text from the HTML.
            var item: [String: Any] = [UTType.utf8PlainText.identifier: text]
            if let html = copied["html"] as? String { item[UTType.html.identifier] = html }
            if let fragment = copied["fragment"], !(fragment is NSNull),
                let data = try? JSONSerialization.data(withJSONObject: fragment, options: [.fragmentsAllowed])
            {
                item[Self.fragmentType] = data
            }
            pasteboard.setItems([item])
        } else {
            pasteboard.string = (textView.textStorage.string as NSString).substring(with: range)
                .replacingOccurrences(of: "\u{FFFC}", with: "")
                .replacingOccurrences(of: "\u{2028}", with: "\n")
        }
        copiedChange = pasteboard.changeCount
        guard cut, textView.isEditable else { return }
        send(["type": "delete", "direction": "backward", "unit": "character"])
    }

    // `decorations` are DecorationInput objects: id, type and attrs, with `from` and `to` (ProseMirror positions) or
    // a `quote`. Answers with the ids of the quotes that are not in the page.
    @discardableResult
    public func decorate(group: String, _ decorations: [[String: Any]]) -> [String] {
        let json = String(data: (try? JSONSerialization.data(withJSONObject: decorations)) ?? Data("[]".utf8), encoding: .utf8)!
        let update = engine.decorate(group: group, json: json)
        apply(update, setSelection: false)
        return update.unplaced
    }

    func event(_ name: String, block key: String) {
        let before = selection
        carried = nil
        let update = engine.dispatch(["type": "event", "key": key, "name": name])
        // Folding what the caret is in puts it on the fold's row, and unfolding takes it from there.
        apply(update, setSelection: update.selection != before || !update.patches.isEmpty)
    }

    // A checkbox or a fold's marker.
    public func toggle(container key: String) {
        // A reader's engine folds in the view alone.
        guard textView.isEditable || !engine.takesEdits else { return }
        event("toggle", block: key)
    }

    // MARK: Drawing blocks

    private func next(_ index: Int) -> Block? {
        index + 1 < blocks.count ? blocks[index + 1] : nil
    }

    // The grey rest of a predicted word is written into the text storage before anyone takes it, as an
    // edit like any other: the engine would have it, and a save would write it.
    private static func withoutInlinePredictions(_ view: UITextView) {
        if #available(iOS 17.0, *) { view.inlinePredictionType = .no }
    }

    // What the page's text holds for a grid cell's text: as many placeholders as it has UTF-16
    // units, so offsets stay the block's. The cell's text itself is only in its grid: the keyboard
    // reads the text around the caret through UITextInput, and its predictions and what
    // autocorrection learns must not come from text it cannot see.
    static func hidden(_ text: String) -> String {
        String(repeating: "\u{FFFC}", count: (text as NSString).length)
    }

    private func attributed(_ index: Int) -> NSAttributedString {
        let block = blocks[index]
        let shape = styles.shape(block, next: next(index))
        let base = styles.attributes(shape)
        let font = base[.font] as! UIFont
        if block.gridCell != nil { return NSAttributedString(string: Self.hidden(block.text), attributes: base) }
        if block.kind == "atom" {
            let attachment = object(
                ObjectContent(block.view, label: block.label ?? block.type, inline: false), font: font,
                label: block.label ?? block.type, link: nil, block: block.key)
            let string = NSMutableAttributedString(attachment: attachment)
            string.addAttributes(base, range: NSRange(location: 0, length: string.length))
            return string
        }
        let string = NSMutableAttributedString(string: block.text, attributes: base)
        for run in block.runs where run.to <= string.length && run.to > run.from {
            let range = NSRange(location: run.from, length: run.to - run.from)
            string.setAttributes(styles.attributes(shape, marks: run.marks.map(\.type)), range: range)
            if let link = run.marks.first(where: { $0.type == "link" }) {
                string.addAttribute(.plumeLink, value: LinkTarget(type: "link", attrs: link.attrs), range: range)
            }
        }
        for decoration in block.decorations where decoration.to > decoration.from && decoration.to <= string.length {
            guard let (key, color) = Styles.attribute(decoration) else { continue }
            string.addAttribute(key, value: color, range: NSRange(location: decoration.from, length: decoration.to - decoration.from))
        }
        for atom in block.atoms where atom.at < string.length {
            let font = string.attribute(.font, at: atom.at, effectiveRange: nil) as? UIFont ?? font
            let content = ObjectContent(atom.view, label: atom.label, inline: true)
            var link: LinkTarget?
            if case .pill(_, let tone) = content, tone == "link" { link = LinkTarget(type: atom.type, attrs: atom.attrs) }
            string.addAttribute(
                .attachment, value: object(content, font: font, label: atom.label, link: link, block: block.key),
                range: NSRange(location: atom.at, length: 1))
        }
        return string
    }

    private func object(_ content: ObjectContent, font: UIFont, label: String, link: LinkTarget?, block: String) -> PlumeAttachment {
        let attachment = PlumeAttachment(
            content: content, font: font, scale: styles.scale, label: label, link: link, images: images)
        attachment.resized = { [weak self, weak attachment] in
            guard let self, let attachment else { return }
            self.relayout(attachment, in: block)
        }
        attachment.event = { [weak self] name in self?.event(name, block: block) }
        attachment.block = block
        return attachment
    }

    private func separator(_ index: Int) -> NSAttributedString {
        NSAttributedString(string: "\n", attributes: styles.attributes(styles.shape(blocks[index], next: next(index))))
    }

    private func whole() -> NSAttributedString {
        let string = NSMutableAttributedString()
        string.beginEditing()
        for index in blocks.indices {
            string.append(attributed(index))
            if index < blocks.count - 1 { string.append(separator(index)) }
        }
        string.endEditing()
        return string
    }

    private func restyle(_ index: Int) {
        let storage = textView.textStorage
        let start = self.start(index)
        let styled = attributed(index)
        guard start + styled.length <= storage.length else { return }
        if blocks[index].kind == "atom" {
            storage.replaceCharacters(in: NSRange(location: start, length: styled.length), with: styled)
        } else {
            styled.enumerateAttributes(in: NSRange(location: 0, length: styled.length)) { attributes, range, _ in
                storage.setAttributes(attributes, range: NSRange(location: start + range.location, length: range.length))
            }
        }
        if index < blocks.count - 1 {
            storage.setAttributes(styles.attributes(styles.shape(blocks[index], next: next(index))), range: NSRange(location: start + styled.length, length: 1))
        }
    }

    // A block whose look depends on the one after it (the last in a callout) when that one changed.
    // A grid's first cell keeps the room its view measured above it.
    func setGridHeight(_ height: CGFloat, table key: String, first index: Int) {
        guard gridHeights[key] != height, blocks.indices.contains(index) else { return }
        gridHeights[key] = height
        let style = styles.paragraph(styles.shape(blocks[index], next: next(index)))
        let length = lengths[index] + (index < blocks.count - 1 ? 1 : 0)
        applying = true
        textView.textStorage.addAttribute(.paragraphStyle, value: style, range: NSRange(location: start(index), length: length))
        applying = false
        if index == 0 { makeRoomForFirst() }
        decorations.invalidate()
    }

    private func restyleParagraph(_ index: Int) {
        guard index >= 0, index < blocks.count, blocks[index].containers.contains(where: { $0.style.fill != nil }) else { return }
        let style = styles.paragraph(styles.shape(blocks[index], next: next(index)))
        let length = lengths[index] + (index < blocks.count - 1 ? 1 : 0)
        textView.textStorage.addAttribute(.paragraphStyle, value: style, range: NSRange(location: start(index), length: length))
    }

    // Everything again, at a new Dynamic Type size.
    func restyleAll() {
        guard textView.markedTextRange == nil else {
            restyleAfterComposition = true
            return
        }
        styles = Styles(traits: textView.traitCollection)
        let selected = textView.selectedRange
        applying = true
        textView.textStorage.setAttributedString(whole())
        if NSMaxRange(selected) <= textView.textStorage.length { textView.selectedRange = selected }
        applying = false
        makeRoomForFirst()
        decorations.removeAll()
    }

    private func relayout(_ attachment: PlumeAttachment, in key: String) {
        guard let index = index(key), !(composing && deferred.contains(key)) else { return }
        let storage = textView.textStorage
        let range = NSRange(location: start(index), length: lengths[index])
        guard NSMaxRange(range) <= storage.length else { return }
        storage.enumerateAttribute(.attachment, in: range) { value, at, stop in
            guard value as AnyObject === attachment else { return }
            applying = true
            storage.beginEditing()
            storage.edited(.editedAttributes, range: at, changeInLength: 0)
            storage.endEditing()
            applying = false
            stop.pointee = true
        }
        decorations.invalidate()
    }

    // MARK: Offsets in the text view and points in the document

    // Past the last block, the text's end.
    func start(_ index: Int) -> Int {
        guard blocks.indices.contains(index) else { return textView.textStorage.length }
        if index >= startsValid {
            var offset = startsValid == 0 ? 0 : starts[startsValid - 1] + lengths[startsValid - 1] + 1
            for at in startsValid...index {
                starts[at] = offset
                offset += lengths[at] + 1
            }
            startsValid = index + 1
        }
        return starts[index]
    }

    private func invalidateStarts(from index: Int) {
        startsValid = min(startsValid, index)
    }

    // Nil when no page is open.
    func locate(_ offset: Int) -> (index: Int, offset: Int)? {
        guard !blocks.isEmpty else { return nil }
        _ = start(blocks.count - 1)
        var low = 0
        var high = blocks.count - 1
        while low < high {
            let middle = (low + high + 1) / 2
            if starts[middle] <= offset { low = middle } else { high = middle - 1 }
        }
        return (low, max(0, min(offset - starts[low], lengths[low])))
    }

    func blockIndex(_ key: String) -> Int? { index(key) }

    // The blocks of the grid table a cell block is in, in order.
    func gridIndices(of index: Int) -> [Int] {
        guard blocks.indices.contains(index), let table = blocks[index].gridCell?.table.key else { return [] }
        var first = index
        while first > 0, blocks[first - 1].gridCell?.table.key == table { first -= 1 }
        var last = index
        while last + 1 < blocks.count, blocks[last + 1].gridCell?.table.key == table { last += 1 }
        return Array(first...last)
    }

    private func index(_ key: String) -> Int? {
        if let index = keys[key], index < blocks.count, blocks[index].key == key { return index }
        guard keysValid < blocks.count else { return nil }
        for index in keysValid..<blocks.count { keys[blocks[index].key] = index }
        keysValid = blocks.count
        if let index = keys[key], index < blocks.count, blocks[index].key == key { return index }
        return nil
    }

    private func point(_ offset: Int) -> Point? {
        guard let (index, inside) = locate(offset) else { return nil }
        return Point(block: blocks[index].key, offset: inside)
    }

    private func offset(_ point: Point) -> Int? {
        guard let index = index(point.block) else { return nil }
        return start(index) + min(point.offset, lengths[index])
    }

    private func same(_ a: SelectionRange, _ b: SelectionRange?) -> Bool {
        guard let b else { return false }
        return (a.anchor == b.anchor && a.head == b.head) || (a.anchor == b.head && a.head == b.anchor)
    }

    public func syncSelection(_ range: NSRange? = nil) {
        if range == nil, let cell = activeCellView() {
            // Selected cells are the engine's; the text view holds only the head's cell.
            if selection?.cells == true { return }
            let picked = cell.selectedRange
            let read = SelectionRange(
                anchor: Point(block: cell.key, offset: picked.location),
                head: Point(block: cell.key, offset: NSMaxRange(picked)))
            guard !same(read, selection) else { return }
            carried = nil
            let update = engine.dispatch(["type": "select", "anchor": read.anchor.json, "head": read.head.json])
            // A caret put on an object in a cell selects the object, as in the page.
            apply(update, setSelection: update.selection.map { $0 != read && isObject($0) } ?? false)
            return
        }
        let range = range ?? textView.selectedRange
        guard let anchor = point(range.location), let head = point(range.location + range.length) else { return }
        let read = SelectionRange(anchor: anchor, head: head)
        guard !same(read, selection) else { return }
        // The text view holds selected blocks as the range they cover; reading that back is
        // not a new selection.
        if let selection, selection.blocks, let a = offset(selection.anchor), let h = offset(selection.head),
            NSRange(location: min(a, h), length: abs(a - h)) == range
        { return }
        carried = nil
        let update = engine.dispatch(["type": "select", "anchor": read.anchor.json, "head": read.head.json])
        // The view takes the engine's answer where it is not what was read: a caret put on an
        // object selects the object (its ring), and a selection from outside a table into its
        // hidden cells comes back over the whole table, as Notes selects (as whole blocks when the
        // tables reach the document's edge). Any other answer is left alone, so a drag is never
        // fought.
        let widened = update.selection.map { selected in
            selected != read && (isObject(selected) || touchesGrid(read) || touchesFold(read))
        } ?? false
        // A block that came or went before it moved its offset in the text.
        apply(update, setSelection: widened || update.patches.contains { $0.type == "splice" })
    }

    private func isObject(_ selected: SelectionRange) -> Bool {
        guard selected.anchor.block == selected.head.block, let index = index(selected.head.block), blocks[index].kind == "atom",
            let a = offset(selected.anchor), let h = offset(selected.head)
        else { return false }
        return abs(h - a) == 1
    }

    private func touchesGrid(_ read: SelectionRange) -> Bool {
        [read.anchor, read.head].contains { index($0.block).map { blocks[$0].gridCell != nil } ?? false }
    }

    // A selection that ends at a fold's row has all it hides, or none.
    private func touchesFold(_ read: SelectionRange) -> Bool {
        [read.anchor, read.head].contains { index($0.block).map { blocks[$0].type == "fold" } ?? false }
    }

    // MARK: Applying what the engine answers

    private func apply(_ update: Update, setSelection: Bool, isOpening: Bool = false) {
        isWhole = !update.more
        findStatus = update.find
        lastUpdate = update
        afterRule = update.ruled != nil
        requests += update.requests
        reportFailure()
        selection = update.selection
        format = update.format
        let storage = textView.textStorage
        applying = true
        if let reset = update.reset {
            replaceAll(reset)
            resyncs += 1
        } else if !update.patches.isEmpty {
            var touched: [String] = []
            storage.beginEditing()
            for patch in update.patches {
                patchesApplied += 1
                if patch.type == "splice" {
                    touched += splice(patch)
                } else if let block = patch.block, let index = index(block.key) {
                    touched.append(block.key)
                    let start = self.start(index)
                    if patch.whole == true {
                        let old = lengths[index]
                        blocks[index] = block
                        lengths[index] = block.length
                        invalidateStarts(from: index + 1)
                        storage.replaceCharacters(in: NSRange(location: start, length: old), with: attributed(index))
                        continue
                    }
                    if let text = patch.text {
                        storage.replaceCharacters(
                            in: NSRange(location: start + text.from, length: text.to - text.from),
                            with: block.gridCell != nil ? Self.hidden(text.insert) : text.insert)
                    }
                    blocks[index] = block
                    lengths[index] = block.length
                    invalidateStarts(from: index + 1)
                    // Changing attributes under marked text ends the composition on some keyboards.
                    if composing && patch.text == nil { deferred.insert(block.key) } else { restyle(index) }
                }
            }
            for key in touched {
                guard let index = index(key) else { continue }
                restyleParagraph(index - 1)
                if !(composing && deferred.contains(key)) { restyleParagraph(index) }
            }
            storage.endEditing()
            decorations.invalidate()
        }
        // The cell editor shows its cell as the engine now has it.
        if let bound = boundCell, let index = index(bound), let cell = blocks[index].gridCell, let view = cellEditorView,
            view.shown != blocks[index], view.markedTextRange == nil
        {
            let kept = view.selectedRange
            applying = true
            view.attributedText = cellText(blocks[index], cell: cell.cell)
            view.shown = blocks[index]
            if NSMaxRange(kept) <= view.textStorage.length { view.selectedRange = kept }
            applying = false
            decorations.invalidate()
        }
        if composing, update.composing == nil { endMarking() } else if composing, update.reset != nil || !update.patches.isEmpty { markAgain(update) }
        makeRoomForFirst()
        // Selected blocks are the page's, also where the last of them is in a cell.
        let inCell = update.selection?.blocks != true && update.selection.flatMap { index($0.head.block) }.map { blocks[$0].gridCell != nil } ?? false
        if setSelection && !inCell && textView.markedTextRange == nil,
            let range = update.selection, let anchor = offset(range.anchor), let head = offset(range.head)
        {
            let wanted = NSRange(location: min(anchor, head), length: abs(anchor - head))
            if textView.selectedRange != wanted { textView.selectedRange = wanted }
        }
        applying = false
        followSelection(into: inCell, setSelection: setSelection)
        for grid in decorations.grids { grid.tint() }
        let blocksSelected = update.selection?.blocks == true
        if blocksSelected != caretHidden {
            caretHidden = blocksSelected
            textView.tintColor = blocksSelected ? .clear : nil
            decorations.invalidate()
        }
        typingAttributes()
        noteObjectSelection()
        noteTypeahead()
        followEngine()
        onChange?()
        if !isOpening, update.reset != nil || !update.patches.isEmpty { onDocumentChange?() }
        for request in update.requests {
            if request.type == "openLink" {
                onOpenLink?(request.node ?? "", request.attrs)
            } else if request.type == "host", let name = request.name {
                onRequest?(name, request.payload)
            }
        }
    }

    private func noteObjectSelection() {
        let range = textView.selectedRange
        let storage = textView.textStorage
        let object =
            range.length == 1 && NSMaxRange(range) <= storage.length
            ? storage.attribute(.attachment, at: range.location, effectiveRange: nil) as? PlumeAttachment : nil
        guard object !== selectedObject else { return }
        selectedObject = object
        decorations.invalidate()
    }

    // The keys of the blocks whose neighbours may need restyling.
    private func splice(_ patch: Patch) -> [String] {
        let storage = textView.textStorage
        var at = 0
        if let after = patch.after {
            guard let index = index(after) else { return [] }
            at = index + 1
        }
        var touched = patch.after.map { [$0] } ?? []
        let count = min(patch.remove?.count ?? 0, blocks.count - at)
        if count > 0 {
            let from = start(at)
            let range: NSRange
            if at + count < blocks.count {
                range = NSRange(location: from, length: start(at + count) - from)
                touched.append(blocks[at + count].key)
            } else {
                let begin = at > 0 ? from - 1 : 0
                range = NSRange(location: begin, length: storage.length - begin)
            }
            storage.replaceCharacters(in: range, with: "")
            for removed in blocks[at..<(at + count)] { keys[removed.key] = nil }
            blocks.removeSubrange(at..<(at + count))
            lengths.removeSubrange(at..<(at + count))
            starts.removeSubrange(at..<(at + count))
            invalidateStarts(from: at)
            keysValid = min(keysValid, at)
        }
        guard let insert = patch.insert, !insert.isEmpty else { return touched }
        let atEnd = at == blocks.count
        let offset = atEnd ? storage.length : start(at)
        blocks.insert(contentsOf: insert, at: at)
        lengths.insert(contentsOf: insert.map(\.length), at: at)
        starts.insert(contentsOf: repeatElement(0, count: insert.count), at: at)
        invalidateStarts(from: at)
        keysValid = min(keysValid, at)
        let piece = NSMutableAttributedString()
        for index in at..<(at + insert.count) {
            if atEnd {
                if index > 0 { piece.append(separator(index - 1)) }
                piece.append(attributed(index))
            } else {
                piece.append(attributed(index))
                piece.append(separator(index))
            }
        }
        storage.insert(piece, at: offset)
        return touched + insert.map(\.key)
    }

    // What the next typed character looks like: the engine's active marks, so bold switched
    // on before typing shows at once.
    // Text typed where the view just deleted text takes the deleted text's marks, as the engine
    // expects (`editNatively`); text typed inside a decorated range takes its background.
    private func typingAttributes() {
        guard textView.markedTextRange == nil, let selection, let format,
            selection.anchor == selection.head, let index = index(selection.head.block),
            blocks[index].kind == "text"
        else { return }
        if blocks[index].gridCell != nil {
            if let cell = activeCellView() {
                var attributes = styles.attributes(cellShape(blocks[index]), marks: format.marks)
                if blocks[index].gridCell?.cell.header == true { attributes = styles.attributes(cellShape(blocks[index]), marks: format.marks + ["bold"]) }
                cell.typingAttributes = attributes
            }
            return
        }
        let block = blocks[index]
        let offset = selection.head.offset
        let marks =
            carried.flatMap { $0.block == block.key && $0.offset == offset ? $0.marks.map(\.type) : nil } ?? format.marks
        var attributes = styles.attributes(styles.shape(block, next: next(index)), marks: marks)
        for decoration in block.decorations where decoration.from < offset && offset < decoration.to {
            if let (key, color) = Styles.attribute(decoration) { attributes[key] = color }
        }
        textView.typingAttributes = attributes
    }

    // MARK: What the text view did

    public func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        if applying { return true }
        if blocks.isEmpty { return false }
        if textView.markedTextRange != nil {
            // UIKit would put the line break in the place of the marked text.
            guard text == "\n" else { return true }
            textView.unmarkText()
            flush()
            send(["type": "split"])
            return false
        }
        // On selected blocks every key is the engine's, and typed text replaces them.
        if let selection, selection.blocks {
            if text.isEmpty { send(["type": "key", "key": "Backspace"]) }
            else if text == "\n" { send(["type": "key", "key": "Enter"]) }
            else { send(["type": "edit", "from": selection.anchor.json, "to": selection.head.json, "text": text, "applied": false]) }
            return false
        }
        guard let from = point(range.location), let to = point(range.location + range.length),
            let index = index(from.block)
        else { return false }
        let block = blocks[index]
        let inside = from.block == to.block && block.kind == "text"
        let caret = textView.selectedRange
        if text.isEmpty && range.length == 1 && caret.length == 0 {
            // Backspace right after an input rule: the engine takes the rule back.
            if afterRule && NSMaxRange(range) == caret.location {
                syncSelection()
                send(["type": "delete", "direction": "backward", "unit": "character"])
                return false
            }
            // Forward delete over a block's end: the engine's Delete (it joins lists as the web does).
            if range.location == caret.location && !inside {
                syncSelection()
                send(["type": "delete", "direction": "forward", "unit": "character"])
                return false
            }
        }
        // In code too: the engine knows when Return leaves the block.
        if text == "\n" {
            syncSelection(range)
            send(["type": "split"])
            return false
        }
        if inside && (block.code || !text.contains("\n")) {
            asked = (range, text)
            return true
        }
        // A selected block object: Backspace deletes it through the keymap, as on the web.
        if block.kind == "atom" && from.block == to.block && text.isEmpty && range.length == 1 {
            syncSelection(range)
            send(["type": "delete", "direction": "backward", "unit": "character"])
            return false
        }
        if text.isEmpty && range.length == 1 && textView.selectedRange.length == 0 && to.offset == 0 {
            syncSelection()
            send(["type": "delete", "direction": "backward", "unit": "character"])
            return false
        }
        send(["type": "edit", "from": from.json, "to": to.json, "text": text, "applied": false])
        return false
    }

    public func textStorage(
        _ textStorage: NSTextStorage, didProcessEditing editedMask: NSTextStorage.EditActions,
        range editedRange: NSRange, changeInLength delta: Int
    ) {
        guard !applying, editedMask.contains(.editedCharacters) else { return }
        pending.append((
            editedRange.location, editedRange.length - delta,
            textStorage.attributedSubstring(from: editedRange).string
        ))
        // textViewDidChange normally comes first. This is for the changes it is not sent for.
        if !flushScheduled {
            flushScheduled = true
            DispatchQueue.main.async { [weak self] in self?.flush() }
        }
    }

    public func textViewDidBeginEditing(_ textView: UITextView) {
        activeCell = nil
        if selectedObject != nil || placeholder != nil { decorations.invalidate() }
    }

    public func textViewDidEndEditing(_ textView: UITextView) {
        if placeholder != nil { decorations.invalidate() }
    }

    public func textViewDidChange(_ textView: UITextView) {
        flush()
    }

    public func textViewDidChangeSelection(_ textView: UITextView) {
        guard !applying, pending.isEmpty else { return }
        if textView.markedTextRange != nil { return }
        compositionEnded()
        syncSelection()
        noteObjectSelection()
        noteTypeahead()
    }

    public func scrollViewDidScroll(_ scrollView: UIScrollView) {
        decorations.layout()
        onScroll?(scrollView.contentOffset.y)
    }

    public func flush() {
        if isMarking { return }
        flushScheduled = false
        let changes = pending
        pending = []
        // An input method or dictation asks no delegate. The page, once open, replaces what it left.
        guard !blocks.isEmpty else { return }
        let marked = textView.markedTextRange != nil
        for (number, reported) in changes.enumerated() {
            guard let change = (changes.count == 1 ? askedFor(reported) : nil) ?? narrowed(reported).map(wholeMarked), let (index, inside) = locate(change.location) else { continue }
            let block = blocks[index]
            let fits =
                block.kind == "text" && inside + change.oldLength <= lengths[index]
                && (block.code || !change.text.contains("\n"))
            let from = Point(block: block.key, offset: inside)
            guard fits else {
                // The text view changed more than one block. The engine is told, and the
                // view starts over from what the engine then holds.
                let to = point(change.location + change.oldLength) ?? from
                let update = engine.dispatch([
                    "type": "edit", "from": from.json, "to": to.json, "text": change.text, "applied": true, "composing": marked,
                ])
                startOver(composingAs: update)
                return
            }
            let typedAt = change.oldLength == 0 ? carried.flatMap { $0.block == block.key && $0.offset == inside ? $0.marks : nil } : nil
            blocks[index] = editNatively(block, from: inside, to: inside + change.oldLength, text: change.text, marks: typedAt)
            lengths[index] = blocks[index].length
            invalidateStarts(from: index + 1)
            composing = marked || givesUp(change.text)
            edits += 1
            var intent: [String: Any] = [
                "type": "edit", "from": from.json,
                "to": Point(block: block.key, offset: inside + change.oldLength).json,
                "text": change.text, "applied": true, "composing": composing,
            ]
            // The native selection is where the whole batch left it, so only its last change can say.
            if number == changes.count - 1 {
                intent["selection"] = nativeSelection(
                    textView.selectedRange, unless: change.location + (change.text as NSString).length)
            }
            let update = engine.dispatch(intent)
            carried =
                change.text.isEmpty && change.oldLength > 0 ? (block.key, inside, marksAt(block, inside)) : nil
            if update.patches.isEmpty && update.reset == nil {
                quietEdits += 1
                decorations.invalidate()
                onDocumentChange?()
            }
            let moved = update.patches.contains { $0.text != nil || $0.type == "splice" }
            if moved && number < changes.count - 1 {
                startOver()
                return
            }
            apply(update, setSelection: !marked && movesSelection(update))
        }
        // One in a cell is not over because the page's own text view has none.
        if !marked, cellEditorView?.markedTextRange == nil {
            compositionEnded()
            // A batch whose last report was no change told the engine nothing of the selection.
            if textView.isFirstResponder, lastUpdate?.ruled == nil { syncSelection() }
        }
    }

    // An input method that takes back all it had marked is still composing: undo then takes back one step, with what
    // its first letter replaced.
    private func givesUp(_ text: String) -> Bool { composing && text.isEmpty }

    // The view shows what the engine holds, its selection included.
    // `composingAs`: the answer that has where an input method's text is now. It goes on there: it would put its next
    // text beside what replaces the marked one.
    private func startOver(composingAs update: Update? = nil) {
        if update?.composing == nil, composing { _ = engine.dispatch(["type": "compositionEnd"]) }
        endMarking()
        resyncs += 1
        show(engine.snapshot())
        if let update, update.composing != nil {
            composing = true
            return markAgain(update)
        }
        guard let selection, !selection.cells, let anchor = offset(selection.anchor), let head = offset(selection.head) else { return }
        applying = true
        textView.selectedRange = NSRange(location: min(anchor, head), length: abs(anchor - head))
        applying = false
    }

    // An edit's `selection`: where the text view has it after changing its own text, when that is
    // not the end of what was inserted, where the engine puts it by itself. Autocorrection changes
    // "im" to "I'm" and leaves the caret after the word; what differs, and is sent, ends before "m".
    private func nativeSelection(_ range: NSRange, unless end: Int, in cell: String? = nil) -> [String: Any]? {
        guard range.location != NSNotFound, range.length > 0 || range.location != end else { return nil }
        let at = { (offset: Int) in cell.map { Point(block: $0, offset: offset) } ?? self.point(offset) }
        guard let anchor = at(range.location), let head = at(NSMaxRange(range)) else { return nil }
        return ["anchor": anchor.json, "head": head.json]
    }

    // After an edit the view made itself its selection is the truth. The engine's is taken only when
    // the engine changed text too: an input rule fired, or something was added or replaced.
    private func movesSelection(_ update: Update) -> Bool {
        update.ruled != nil || update.reset != nil
            || update.patches.contains { $0.text != nil || $0.whole == true || $0.type == "splice" }
    }

    // The text storage reports a wider range than what changed when it fixes attributes
    // next to the edit: typing at the end of a line arrives as "x\n" replacing "\n".
    // A change as UIKit asked for it: autocorrection replaces a word, which takes the marks of its beginning,
    // also where only some of its letters change.
    private var asked: (range: NSRange, text: String)?
    private func askedFor(_ change: (location: Int, oldLength: Int, text: String)) -> (location: Int, oldLength: Int, text: String)? {
        defer { asked = nil }
        guard let (range, text) = asked, range.length > 1, !text.isEmpty else { return nil }
        // Reported narrower, or with what stands beside it (`narrowed`).
        let reported = NSRange(location: change.location, length: change.oldLength)
        guard [range, reported].contains(NSUnionRange(range, reported)),
            (text as NSString).length - range.length == (change.text as NSString).length - change.oldLength
        else { return nil }
        return (range.location, range.length, text)
    }

    private func narrowed(
        _ change: (location: Int, oldLength: Int, text: String)
    ) -> (location: Int, oldLength: Int, text: String)? {
        let old = held(change.location, change.oldLength) as NSString
        let new = change.text as NSString
        var tail = 0
        while tail < old.length && tail < new.length
            && old.character(at: old.length - 1 - tail) == new.character(at: new.length - 1 - tail)
        { tail += 1 }
        var head = 0
        while head < old.length - tail && head < new.length - tail && old.character(at: head) == new.character(at: head) {
            head += 1
        }
        if head + tail == old.length && head + tail == new.length { return nil }
        return (
            change.location + head, old.length - head - tail,
            new.substring(with: NSRange(location: head, length: new.length - head - tail))
        )
    }

    // The text the adapter holds for a range of the text view, separators included.
    private func held(_ location: Int, _ length: Int) -> String {
        guard length > 0, var index = locate(location)?.index else { return "" }
        var result = ""
        let end = location + length
        while index < blocks.count {
            let start = self.start(index)
            if start >= end { break }
            let held = blocks[index].gridCell != nil ? Self.hidden(blocks[index].text) : blocks[index].text
            let text = (held as NSString).appending(index < blocks.count - 1 ? "\n" : "") as NSString
            let from = max(location, start) - start
            let to = min(end, start + text.length) - start
            if to > from { result += text.substring(with: NSRange(location: from, length: to - from)) }
            index += 1
        }
        return result
    }

    // An input method replaces all it has marked, whatever of it changed: the engine takes what an edit
    // of a composition covers for the marked text.
    private func wholeMarked(_ change: (location: Int, oldLength: Int, text: String)) -> (location: Int, oldLength: Int, text: String) {
        guard let marked = textView.markedTextRange else { return change }
        let from = textView.offset(from: textView.beginningOfDocument, to: marked.start)
        let to = textView.offset(from: textView.beginningOfDocument, to: marked.end)
        let added = (change.text as NSString).length
        guard from <= change.location, change.location + added <= to else { return change }
        let text = (textView.textStorage.string as NSString).substring(with: NSRange(location: from, length: to - from))
        return (from, to - from - added + change.oldLength, text)
    }

    // UIKit forgets which text is marked when other text of the storage changes, and the input method would
    // put its next text beside it. Marked again where the engine has it.
    private func markAgain(_ update: Update) {
        guard let range = update.composing, let index = index(range.block) else { return }
        if let cell = blocks[index].gridCell { return markAgain(NSRange(location: range.from, length: range.to - range.from), in: blocks[index], cell.cell) }
        let text = NSRange(location: start(index) + range.from, length: range.to - range.from)
        guard text.length > 0, NSMaxRange(text) <= textView.textStorage.length else { return }
        let marked = (textView.textStorage.string as NSString).substring(with: text)
        let wasApplying = applying
        applying = true
        isMarking = true
        defer { isMarking = false }
        if textView.markedTextRange != nil { textView.unmarkText() }
        // Nothing is marked right now: a line that someone else has made a heading can look like one.
        restyleDeferred()
        textView.selectedRange = text
        textView.setMarkedText(marked, selectedRange: NSRange(location: text.length, length: 0))
        applying = wasApplying
    }
    private func markAgain(_ text: NSRange, in block: Block, _ cell: Cell) {
        guard let view = cellEditorView, view.key == block.key, view.shown != block || view.markedTextRange == nil, text.length > 0, NSMaxRange(text) <= (block.text as NSString).length else { return }
        let wasApplying = applying
        applying = true
        view.unmarkText()
        view.attributedText = cellText(block, cell: cell)
        view.shown = block
        view.selectedRange = text
        view.setMarkedText((block.text as NSString).substring(with: text), selectedRange: NSRange(location: text.length, length: 0))
        applying = wasApplying
    }
    // The engine has ended the composition, by a selection elsewhere say: what was composed stays as it is, and
    // the input method lets go of it. The engine is not told: it knows, and its input rules must not run.
    private func endMarking() {
        let wasApplying = applying
        applying = true
        isMarking = true
        for view: UITextView? in [textView, cellEditorView] where view?.markedTextRange != nil { view?.unmarkText() }
        isMarking = false
        // Also where nothing is marked any more, since someone else has deleted what was.
        composing = false
        restyleDeferred()
        applying = wasApplying
    }
    private func restyleDeferred() {
        for key in deferred { if let index = index(key) { restyle(index) } }
        deferred = []
    }
    // What UIKit reports meanwhile is no end of the composition.
    private var isMarking = false

    private func compositionEnded() {
        guard composing else { return }
        // Committing can move the caret without changing text: the engine hears of it before its
        // input rules run at the caret.
        syncSelection()
        composing = false
        send(["type": "compositionEnd"])
        applying = true
        for key in deferred { if let index = index(key) { restyle(index) } }
        applying = false
        deferred = []
        if restyleAfterComposition {
            restyleAfterComposition = false
            restyleAll()
        }
    }

    // MARK: Grid cells

    func activeCellView() -> CellTextView? {
        guard let activeCell, let view = cellEditorView, view.key == activeCell, view.isFirstResponder else { return nil }
        return view
    }

    // The cell editor on a cell block, showing its text, in its grid; nil when the block is not a
    // cell. A table not drawn yet is scrolled to first.
    @discardableResult
    func bindCell(_ key: String) -> CellTextView? {
        guard let index = index(key), let cell = blocks[index].gridCell else { return nil }
        let view = cellEditor
        if view.key != key {
            // TextKit's estimates move as it lays out what it scrolls to: a few rounds reach it.
            for _ in 0..<4 where decorations.grid(for: cell.table.key) == nil {
                textView.scrollRangeToVisible(NSRange(location: start(index), length: lengths[index]))
                textView.layoutIfNeeded()
            }
            let wasApplying = applying
            applying = true
            view.key = key
            view.shown = nil
            if view.markedTextRange != nil { view.unmarkText() }
            view.attributedText = cellText(blocks[index], cell: cell.cell)
            view.shown = blocks[index]
            applying = wasApplying
            decorations.refreshGrids()
        }
        return decorations.grid(for: cell.table.key) == nil ? nil : view
    }

    // The cell editor off its cell, the cell drawn as text again.
    private func unbindCell() {
        guard let view = cellEditorView, !view.key.isEmpty else { return }
        view.key = ""
        view.shown = nil
        view.removeFromSuperview()
        decorations.refreshGrids()
    }

    private func cellShape(_ block: Block) -> Shape {
        var shape = Shape()
        shape.cell = true
        shape.tall = block.isTall
        if block.code { shape.font = Styles.code }
        if block.type == "heading" { shape.font = min(max(block.attrs["level"]?.int ?? 1, 1), 6) }
        switch block.gridCell?.cell.align {
        case "center": shape.align = .center
        case "right": shape.align = .right
        default: break
        }
        return shape
    }

    // A cell block's text as its cell's text view shows it: no indent, a header bold, inline
    // objects as pictures (a cell's text view has no overlay to draw them).
    // `sample`: one letter in the cell's style, to measure an empty cell's line by.
    func cellText(_ block: Block, cell: Cell, sample: Bool = false) -> NSAttributedString {
        let shape = cellShape(block)
        let extra = cell.header ? ["bold"] : []
        let base = styles.attributes(shape, marks: extra)
        if sample { return NSAttributedString(string: "X", attributes: base) }
        // An object is drawn by its label; the cell editor only has the keyboard for it.
        if block.kind == "atom" {
            return NSAttributedString(string: block.text, attributes: base.merging([.foregroundColor: UIColor.clear]) { $1 })
        }
        let string = NSMutableAttributedString(string: block.text, attributes: base)
        for run in block.runs where run.to <= string.length && run.to > run.from {
            let range = NSRange(location: run.from, length: run.to - run.from)
            string.setAttributes(styles.attributes(shape, marks: run.marks.map(\.type) + extra), range: range)
            if let link = run.marks.first(where: { $0.type == "link" }) {
                string.addAttribute(.plumeLink, value: LinkTarget(type: "link", attrs: link.attrs), range: range)
            }
        }
        for atom in block.atoms where atom.at < string.length {
            let font = string.attribute(.font, at: atom.at, effectiveRange: nil) as? UIFont ?? styles.body
            let text = atom.view["text"]?.string ?? atom.label
            let pill = PillView(text: text, tone: atom.view["tone"]?.string ?? "neutral", font: font, mono: false)
            let size = PillView.measure(text, font: font)
            pill.frame = CGRect(origin: .zero, size: CGSize(width: size.width, height: ceil(font.lineHeight)))
            pill.layoutIfNeeded()
            let image = UIGraphicsImageRenderer(bounds: pill.bounds).image { pill.layer.render(in: $0.cgContext) }
            let attachment = NSTextAttachment(image: image)
            attachment.bounds = CGRect(x: 0, y: font.descender, width: image.size.width, height: image.size.height)
            attachment.accessibilityLabel = atom.label
            string.addAttribute(.attachment, value: attachment, range: NSRange(location: atom.at, length: 1))
        }
        return string
    }

    // An object that is a block of its own in a cell: an image, a divider.
    func cellObject(_ block: Block) -> PlumeAttachment {
        let label = block.label ?? block.type
        let attachment = PlumeAttachment(
            content: ObjectContent(block.view, label: label, inline: false), font: styles.body, scale: styles.scale,
            label: label, link: nil, images: images)
        attachment.block = block.key
        attachment.event = { [weak self] name in self?.event(name, block: block.key) }
        attachment.resized = { [weak self] in
            self?.decorations.refreshGrids()
            self?.decorations.invalidate()
        }
        return attachment
    }

    // While cells are selected every key and typed text is the engine's; Return is a cell key;
    // text within the block is typed natively.
    func cellShouldChange(_ view: CellTextView, _ range: NSRange, _ text: String) -> Bool {
        if applying { return true }
        if view.markedTextRange != nil {
            guard text == "\n" else { return true }
            view.unmarkText()
            send(["type": "key", "key": "Enter"])
            return false
        }
        guard let selection, let index = index(view.key) else { return false }
        if selection.cells || (blocks[index].kind == "atom" && text != "\n") {
            if text.isEmpty { send(["type": "delete", "direction": "backward", "unit": "character"]) }
            else if text == "\n" { send(["type": "key", "key": "Enter"]) }
            else { send(["type": "edit", "from": selection.anchor.json, "to": selection.head.json, "text": text, "applied": false]) }
            return false
        }
        if text == "\n" {
            syncSelection()
            send(["type": "key", "key": "Enter"])
            return false
        }
        if text.contains("\n") {
            let from = Point(block: view.key, offset: range.location)
            let to = Point(block: view.key, offset: NSMaxRange(range))
            send(["type": "edit", "from": from.json, "to": to.json, "text": text, "applied": false])
            return false
        }
        return true
    }

    // What the cell's text view changed itself, read from what it shows against the block: also
    // what marked text and autocorrection did.
    func cellDidChange(_ view: CellTextView) {
        guard !applying, !view.isMarking, let index = index(view.key) else { return }
        let block = blocks[index]
        let old = block.text as NSString
        let new = view.textStorage.string as NSString
        var head = 0
        while head < old.length && head < new.length && old.character(at: head) == new.character(at: head) { head += 1 }
        var tail = 0
        while tail < old.length - head && tail < new.length - head
            && old.character(at: old.length - 1 - tail) == new.character(at: new.length - 1 - tail)
        { tail += 1 }
        // All of the marked text, as in the page (`wholeMarked`): the engine marks what it is told of.
        if let range = view.markedTextRange {
            let start = view.offset(from: view.beginningOfDocument, to: range.start)
            let end = view.offset(from: view.beginningOfDocument, to: range.end)
            (head, tail) = (min(head, start), min(tail, new.length - end))
        }
        let from = head
        let to = old.length - tail
        let text = new.substring(with: NSRange(location: head, length: new.length - head - tail))
        guard to > from || !text.isEmpty else { return }
        let marked = view.markedTextRange != nil
        let typedAt = to == from ? carried.flatMap { $0.block == block.key && $0.offset == from ? $0.marks : nil } : nil
        // The main text view holds the cell's text too, flat and invisible: offsets stay one.
        applying = true
        textView.textStorage.replaceCharacters(
            in: NSRange(location: start(index) + from, length: to - from),
            with: NSAttributedString(string: Self.hidden(text), attributes: styles.attributes(styles.shape(block, next: next(index)))))
        applying = false
        blocks[index] = editNatively(block, from: from, to: to, text: text, marks: typedAt)
        lengths[index] = blocks[index].length
        invalidateStarts(from: index + 1)
        view.shown = blocks[index]
        composing = marked || givesUp(text)
        edits += 1
        var intent: [String: Any] = [
            "type": "edit", "from": Point(block: block.key, offset: from).json,
            "to": Point(block: block.key, offset: to).json, "text": text, "applied": true, "composing": composing,
        ]
        intent["selection"] = nativeSelection(view.selectedRange, unless: from + (text as NSString).length, in: block.key)
        let update = engine.dispatch(intent)
        carried = text.isEmpty && to > from ? (block.key, from, marksAt(block, from)) : nil
        if update.patches.isEmpty && update.reset == nil {
            quietEdits += 1
            onDocumentChange?()
        }
        apply(update, setSelection: !marked && movesSelection(update))
        decorations.invalidate()
        reveal(view)
        if !marked { compositionEnded() }
    }

    func cellSelectionChanged(_ view: CellTextView) {
        guard !applying, !view.isMarking, view.markedTextRange == nil else { return }
        activeCell = view.key
        compositionEnded()
        syncSelection()
    }

    // An input method committed its text in a cell. When the text it commits is what it marked,
    // the cell's text view reports no change and may report no selection change either.
    func cellCompositionCommitted(_ view: CellTextView) {
        guard !applying, view.markedTextRange == nil, activeCell == view.key else { return }
        compositionEnded()
    }

    func cellBeganEditing(_ view: CellTextView) {
        activeCell = view.key
        reveal(view)
    }

    // The caret in view, the page's or a grid cell's.
    public func revealSelection() {
        if let cell = activeCellView() { reveal(cell) } else if textView.isFirstResponder {
            textView.scrollRangeToVisible(textView.selectedRange)
        }
    }

    // The page scrolls a cell's caret into view, as it does its own (the cell is not in its text).
    func reveal(_ view: CellTextView) {
        guard let end = view.selectedTextRange?.end else { return }
        let caret = view.convert(view.caretRect(for: end), to: textView)
        textView.scrollRectToVisible(caret.insetBy(dx: 0, dy: -12), animated: false)
    }

    private func selectCaret(in view: CellTextView) {
        let at = Point(block: view.key, offset: view.selectedRange.location).json
        send(["type": "select", "anchor": at, "head": at], setSelection: false)
    }

    // An input method asks nobody before it writes. Over selected cells its text goes in the place of all of theirs,
    // which only the engine can do; then it is marked where the engine has put it. False: the view does it itself.
    func cellComposes(_ view: CellTextView, _ text: String) -> Bool {
        guard !applying, view.isEditable, let selection, selection.cells else { return false }
        let update = engine.dispatch([
            "type": "edit", "from": selection.anchor.json, "to": selection.head.json, "text": text, "applied": false, "composing": true,
        ])
        composing = true
        apply(update, setSelection: true)
        return true
    }

    func cellBackspaceAtStart(_ view: CellTextView) {
        activeCell = view.key
        syncSelection()
        send(["type": "delete", "direction": "backward", "unit": "character"])
    }

    // The keys "Keys an adapter sends" gives a cell: Tab and Shift-Tab, Return, ArrowUp on the
    // first line and ArrowDown on the last (with or without Shift), Shift-ArrowLeft at the start,
    // Shift-ArrowRight at the end; every key while cells are selected; and the rest as anywhere.
    @discardableResult
    func cellKey(_ name: String, in view: CellTextView) -> Bool {
        if asksForFind(name) { return true }
        activeCell = view.key
        syncSelection()
        let parts = name.split(separator: "-")
        let modifiers = Set(parts.dropLast())
        let base = String(parts.last ?? "")
        let range = view.selectedRange
        let line = { (offset: Int) -> CGFloat in
            guard let position = view.position(from: view.beginningOfDocument, offset: offset) else { return 0 }
            return view.caretRect(for: position).midY
        }
        let wanted: Bool
        if selection?.cells == true || name == "Escape" || !modifiers.isDisjoint(with: ["Meta", "Ctrl", "Alt"]) {
            wanted = true
        } else {
            switch base {
            case "Tab", "Enter": wanted = true
            case "ArrowUp": wanted = abs(line(range.location) - line(0)) < 2
            case "ArrowDown": wanted = abs(line(NSMaxRange(range)) - line(view.textStorage.length)) < 2
            case "ArrowLeft": wanted = modifiers.contains("Shift") && range.location == 0
            case "ArrowRight": wanted = modifiers.contains("Shift") && NSMaxRange(range) == view.textStorage.length
            default: wanted = false
            }
        }
        guard wanted, textView.isEditable else { return false }
        keysSent += 1
        return send(["type": "key", "key": name]).handled
    }

    // After an update: the selection's head in a cell gives that cell's text view the keyboard and
    // the selection; out of the grid, the main text view takes them back.
    private func followSelection(into cell: Bool, setSelection: Bool) {
        guard let selection else { return }
        if cell, let head = index(selection.head.block) {
            activeCell = blocks[head].key
            guard let view = bindCell(blocks[head].key) else { return }
            focus(view, setSelection: setSelection)
            return
        }
        guard activeCell != nil else { return }
        activeCell = nil
        if cellEditorView?.isFirstResponder == true { textView.becomeFirstResponder() }
        unbindCell()
    }

    // A cell's text view, made first responder with the engine's selection in it.
    func focus(_ view: CellTextView, setSelection: Bool = true) {
        guard let selection, activeCell == view.key else { return }
        let wasApplying = applying
        applying = true
        if !view.isFirstResponder && textView.isFirstResponder {
            view.becomeFirstResponder()
        }
        if setSelection && view.markedTextRange == nil {
            let length = view.textStorage.length
            let a = selection.anchor.block == view.key ? min(selection.anchor.offset, length) : 0
            let h = selection.head.block == view.key ? min(selection.head.offset, length) : length
            // Selected cells are drawn by their tint, not the text view's highlight and handles.
            let wanted = selection.cells
                ? NSRange(location: h, length: 0) : NSRange(location: min(a, h), length: abs(a - h))
            if view.selectedRange != wanted { view.selectedRange = wanted }
        }
        applying = wasApplying
        reveal(view)
    }

    // MARK: Typing ahead

    // An empty page: one empty paragraph.
    var showsPlaceholder: Bool {
        guard placeholder != nil, blocks.count == 1, let only = blocks.first else { return false }
        return only.kind == "text" && only.type == "paragraph" && only.text.isEmpty && only.containers.isEmpty
    }

    private static let wikiStop = CharacterSet(charactersIn: "[]|#^\n\u{FFFC}\u{2028}")

    // The unfinished `[[query` or `/query` (at the block's start or after a space) before a caret
    // in a text block: the person is picking a page or a block kind.
    private func findTypeahead() -> Typeahead? {
        guard textView.markedTextRange == nil, let selection, selection.anchor == selection.head, !selection.blocks,
            let index = index(selection.head.block), blocks[index].kind == "text", !blocks[index].code,
            blocks[index].gridCell == nil
        else { return nil }
        let text = blocks[index].text as NSString
        let caret = selection.head.offset
        guard caret <= text.length else { return nil }
        let start = max(0, caret - 80)
        let before = text.substring(with: NSRange(location: start, length: caret - start)) as NSString
        let open = before.range(of: "[[", options: .backwards)
        if typeaheadTriggers.contains("[["), open.location != NSNotFound {
            let query = before.substring(from: NSMaxRange(open))
            if query.rangeOfCharacter(from: Self.wikiStop) == nil, query.count <= 60 {
                return typeahead("[[", query, block: index, from: start + open.location, to: caret)
            }
        }
        let slash = before.range(of: "/", options: .backwards)
        guard typeaheadTriggers.contains("/"), slash.location != NSNotFound else { return nil }
        let at = start + slash.location
        let atStart = at == 0 || (text.substring(with: NSRange(location: at - 1, length: 1)).rangeOfCharacter(from: .whitespaces) != nil)
        let query = before.substring(from: NSMaxRange(slash))
        guard atStart, query.count <= 24, !query.hasPrefix(" "), !query.hasSuffix("  "),
            query.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) || $0 == " " })
        else { return nil }
        return typeahead("/", query, block: index, from: at, to: caret)
    }

    private func typeahead(_ trigger: String, _ query: String, block index: Int, from: Int, to: Int) -> Typeahead {
        var rect = CGRect.null
        if let end = textView.position(from: textView.beginningOfDocument, offset: start(index) + to) {
            rect = textView.caretRect(for: end)
        }
        return Typeahead(trigger: trigger, query: query, block: blocks[index].key, from: from, to: to, rect: rect)
    }

    private func noteTypeahead() {
        let found = findTypeahead()
        guard found != typeahead else { return }
        typeahead = found
        onTypeahead?(found)
    }

    // Replaces the typed `[[query` or `/query` with what was picked: `insertWikiLink` replaces the
    // selected range; any other command runs once the range is deleted.
    public func complete(_ typeahead: Typeahead, command name: String, args: [String: Any]? = nil) {
        let anchor = Point(block: typeahead.block, offset: typeahead.from)
        let head = Point(block: typeahead.block, offset: typeahead.to)
        send(["type": "select", "anchor": anchor.json, "head": head.json])
        if name != "insertWikiLink" {
            send(["type": "delete", "direction": "backward", "unit": "character"])
        }
        command(name, args: args)
    }

    // As typed, where the caret is.
    public func insert(_ text: String) { (activeCellView() ?? textView).insertText(text) }
    public var isInCell: Bool { activeCellView() != nil }

    // MARK: Comments

    func comment(at point: CGPoint) -> String? {
        guard let position = textView.closestPosition(to: point),
            // Beside the text, a tap only puts the caret at the line's end.
            textView.caretRect(for: position).insetBy(dx: -24, dy: -4).contains(point),
            let (index, inside) = locate(textView.offset(from: textView.beginningOfDocument, to: position))
        else { return nil }
        // Where one lies in another, the shorter.
        return blocks[index].decorations.filter { $0.group == "comments" && $0.from <= inside && inside <= $0.to }.min { $0.to - $0.from < $1.to - $1.from }?.id
    }

    // How the commented passages in these blocks read now, by their ids.
    public func commented(in keys: Set<String>) -> [String: JSON] {
        let ids = Set(blocks.filter { keys.contains($0.key) }.flatMap { $0.decorations.filter { $0.group == "comments" }.map(\.id) })
        var ends: [String: (from: Point, to: Point)] = [:]
        for block in blocks {
            for part in block.decorations where part.group == "comments" && ids.contains(part.id) {
                let to = Point(block: block.key, offset: part.to)
                ends[part.id] = (ends[part.id]?.from ?? Point(block: block.key, offset: part.from), to)
            }
        }
        return ends.compactMapValues { engine.quote(SelectionRange(anchor: $0.from, head: $0.to)) }
    }

    public func textView(_: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? { editMenu(range, suggestedActions) }

    func editMenu(_ range: NSRange, _ suggested: [UIMenuElement]) -> UIMenu? {
        guard let onComment, range.length > 0 else { return nil }
        let comment = UIAction(title: "Comment", image: UIImage(systemName: "text.bubble")) { [weak self] _ in
            guard let self else { return }
            flush()
            if let quote = engine.quote() { onComment(quote) }
        }
        return UIMenu(children: [comment] + suggested)
    }

    // MARK: Links

    public func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        selectedAtTouch = textView.selectedRange.length > 0 || textView.markedTextRange != nil
        return true
    }

    public func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool { true }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        guard gesture.state == .ended, !selectedAtTouch else { return }
        let point = gesture.location(in: textView)
        if openLink(at: point) { return }
        if let onOpenComment, let id = comment(at: point) {
            // UIKit has put the caret there, and the keyboard would come over what opens.
            DispatchQueue.main.async { [weak self] in self?.blur() }
            return onOpenComment(id)
        }
        if openCell(at: point) { return }
        // After UIKit has put the caret where the tap was.
        DispatchQueue.main.async { [weak self] in self?.selectObject(at: point) }
    }

    // The table cell under a point: its table's block, row, column and text.
    public func tableCell(at point: CGPoint) -> (block: String, row: Int, column: Int, text: String)? {
        guard let (attachment, view) = decorations.object(at: point), case .table(let rows) = attachment.content,
            let table = view as? TableView, let key = attachment.block,
            let (row, column) = table.cell(at: textView.convert(point, to: table))
        else { return nil }
        return (key, row, column, rows[row][column])
    }

    // A tap on a table cell: a sheet with its text, which on Done replaces the cell's content.
    @discardableResult
    public func openCell(at point: CGPoint) -> Bool {
        guard textView.isEditable, let cell = tableCell(at: point),
            var presenter = textView.window?.rootViewController
        else { return false }
        while let next = presenter.presentedViewController { presenter = next }
        let editor = CellEditor(title: cell.row == 0 ? "Header" : "Cell", text: cell.text) { [weak self] text in
            guard let self, !self.editCell(block: cell.block, row: cell.row, column: cell.column, text: text) else { return nil }
            return "This cell has an image or a list, which text would replace. Edit it in Lydie on a computer."
        }
        let sheet = UINavigationController(rootViewController: editor)
        if let controller = sheet.sheetPresentationController {
            controller.detents = [.medium()]
            controller.prefersGrabberVisible = true
        }
        presenter.present(sheet, animated: UIView.areAnimationsEnabled)
        return true
    }

    // Mod-k's request: a sheet with the selected link's address. Done sets it on the selection
    // (the engine selected the link's text); an empty address takes the link off.
    public func openLinkEditor(href: String?) {
        guard textView.isEditable, var presenter = textView.window?.rootViewController else { return }
        while let next = presenter.presentedViewController { presenter = next }
        let editor = CellEditor(title: "Link", text: href ?? "", url: true) { [weak self] address in
            self?.command("link", args: ["href": address])
            return nil
        }
        let sheet = UINavigationController(rootViewController: editor)
        if let controller = sheet.sheetPresentationController {
            controller.detents = [.medium()]
            controller.prefersGrabberVisible = true
        }
        presenter.present(sheet, animated: UIView.areAnimationsEnabled)
    }

    // The sheet open over the text view, for the self-test and the app's probe.
    public var presentedSheet: (text: UITextView, done: () -> Void)? {
        var presented = textView.window?.rootViewController
        while let next = presented?.presentedViewController { presented = next }
        guard let editor = (presented as? UINavigationController)?.viewControllers.first as? CellEditor else { return nil }
        editor.loadViewIfNeeded()
        return (editor.text, { [weak editor] in editor?.done() })
    }

    // False for a cell with an image or a list, which text would replace.
    @discardableResult
    public func editCell(block key: String, row: Int, column: Int, text: String) -> Bool {
        send(
            ["type": "event", "key": key, "name": "editCell", "payload": ["row": row, "column": column, "text": text]],
            setSelection: false
        ).handled
    }

    // Selects the object under a point: its one character, which on a block object is the
    // engine's node selection.
    @discardableResult
    public func selectObject(at point: CGPoint) -> Bool {
        guard let (attachment, _) = decorations.object(at: point), let key = attachment.block,
            let index = index(key)
        else { return false }
        if case .button = attachment.content { return false }
        let storage = textView.textStorage
        let range = NSRange(location: start(index), length: lengths[index])
        var found: Int?
        storage.enumerateAttribute(.attachment, in: range) { value, at, stop in
            if value as AnyObject === attachment {
                found = at.location
                stop.pointee = true
            }
        }
        guard let found else { return false }
        if !textView.isFirstResponder { textView.becomeFirstResponder() }
        textView.selectedRange = NSRange(location: found, length: 1)
        syncSelection()
        noteObjectSelection()
        return true
    }

    // Opens what is under a point of the text view: a link pill or text with a link mark.
    @discardableResult
    public func openLink(at point: CGPoint) -> Bool {
        guard let target = link(at: point), let onOpenLink else { return false }
        onOpenLink(target.type, target.attrs)
        return true
    }

    func link(at point: CGPoint) -> LinkTarget? {
        guard let position = textView.closestPosition(to: point) else { return nil }
        let storage = textView.textStorage
        let offset = textView.offset(from: textView.beginningOfDocument, to: position)
        for at in [offset, offset - 1] where at >= 0 && at < storage.length {
            guard let start = textView.position(from: textView.beginningOfDocument, offset: at),
                let end = textView.position(from: start, offset: 1), let range = textView.textRange(from: start, to: end)
            else { continue }
            let hit = textView.selectionRects(for: range).contains { $0.rect.insetBy(dx: -2, dy: -2).contains(point) }
            guard hit else { continue }
            if let attachment = storage.attribute(.attachment, at: at, effectiveRange: nil) as? PlumeAttachment,
                let link = attachment.link
            {
                return link
            }
            if let link = storage.attribute(.plumeLink, at: at, effectiveRange: nil) as? LinkTarget { return link }
        }
        return nil
    }

    // MARK: Accessibility

    // The checkboxes, cells and images near the screen, for the view around the text view to list after it.
    public var accessibleObjects: [Any] { links + decorations.accessible }

    // Those on screen, from the top: to pages and to addresses.
    private var links: [LinkElement] {
        let seen = textView.bounds.inset(by: textView.adjustedContentInset)
        guard let first = textView.closestPosition(to: CGPoint(x: seen.minX, y: seen.minY)), let last = textView.closestPosition(to: CGPoint(x: seen.maxX, y: seen.maxY)) else { return [] }
        let from = textView.offset(from: textView.beginningOfDocument, to: first)
        let to = min(textView.offset(from: textView.beginningOfDocument, to: last), textView.textStorage.length)
        guard from < to else { return [] }
        var found: [LinkElement] = []
        func add(_ target: LinkTarget, _ label: String, _ range: NSRange) {
            guard let start = textView.position(from: textView.beginningOfDocument, offset: range.location), let end = textView.position(from: start, offset: range.length),
                let span = textView.textRange(from: start, to: end)
            else { return }
            let rects = textView.selectionRects(for: span).map(\.rect).filter { $0.width > 0 && $0.height > 0 }
            guard let line = rects.first else { return }
            found.append(LinkElement(in: textView, label: label, place: rects.reduce(line) { $0.union($1) }, point: CGPoint(x: line.midX, y: line.midY)) { [weak self] in
                self?.onOpenLink?(target.type, target.attrs)
            })
        }
        let storage = textView.textStorage
        // With all of the lines at the edges.
        let range = (storage.string as NSString).paragraphRange(for: NSRange(location: from, length: to - from))
        var targets: [(LinkTarget, String, NSRange)] = []
        storage.enumerateAttribute(.attachment, in: range) { value, at, _ in
            if let attachment = value as? PlumeAttachment, let link = attachment.link { targets.append((link, attachment.accessibilityLabel ?? "Link", at)) }
        }
        storage.enumerateAttribute(.plumeLink, in: range) { value, at, _ in
            if let link = value as? LinkTarget { targets.append((link, (storage.string as NSString).substring(with: at), at)) }
        }
        // A cell's text is its grid's to tell of.
        for (link, label, at) in targets.sorted(by: { $0.2.location < $1.2.location }) where locate(at.location).map({ blocks[$0.index].gridCell == nil }) ?? false { add(link, label, at) }
        return found
    }

    // Actions on what the caret is in, for VoiceOver: tick a task, open a link.
    private func accessibilityActions() -> [UIAccessibilityCustomAction] {
        var actions: [UIAccessibilityCustomAction] = []
        guard let index = locate(textView.selectedRange.location)?.index else { return actions }
        if let task = blocks[index].containers.last(where: { $0.style.marker?.kind == "checkbox" }) {
            let checked = task.style.marker?.checked == true
            let key = task.key
            actions.append(UIAccessibilityCustomAction(name: checked ? "Mark as not done" : "Mark as done") { [weak self] _ in
                self?.toggle(container: key)
                return true
            })
        }
        let location = textView.selectedRange.location
        let storage = textView.textStorage
        for at in [location, location - 1] where at >= 0 && at < storage.length {
            let target =
                (storage.attribute(.attachment, at: at, effectiveRange: nil) as? PlumeAttachment)?.link
                ?? storage.attribute(.plumeLink, at: at, effectiveRange: nil) as? LinkTarget
            if let target {
                actions.append(UIAccessibilityCustomAction(name: "Open link") { [weak self] _ in
                    self?.onOpenLink?(target.type, target.attrs)
                    return true
                })
                break
            }
        }
        return actions
    }

    // MARK: For the self-test

    // The cell editor, on a grid cell's block.
    public func cellTextView(_ key: String) -> UITextView? { bindCell(key) }

    // Puts the keyboard in a cell, its caret at `offset` (the end when nil), as a tap does.
    @discardableResult
    public func enterCell(_ key: String, offset: Int? = nil) -> Bool {
        // One text view edits every cell: a composition ends in the cell it was begun in.
        if let current = activeCellView(), current.key != key, current.markedTextRange != nil { current.unmarkText() }
        guard let view = bindCell(key) else { return false }
        activeCell = key
        view.becomeFirstResponder()
        view.selectedRange = NSRange(location: offset ?? view.textStorage.length, length: 0)
        // Selected cells are the engine's, which the text view's range does not take back.
        if selection?.cells == true { selectCaret(in: view) }
        // The range may already have been there, which tells no delegate.
        syncSelection()
        return true
    }

    // A tap on a cell's text: the caret where the tap was (`point` in the grid's coordinates).
    func enterCell(_ key: String, at point: CGPoint) {
        if let current = activeCellView(), current.key != key, current.markedTextRange != nil { current.unmarkText() }
        guard let view = bindCell(key), let grid = view.superview?.superview else { return }
        let inView = grid.convert(point, to: view)
        let offset = view.closestPosition(to: inView).map { view.offset(from: view.beginningOfDocument, to: $0) }
        enterCell(key, offset: offset)
    }

    // Typed into the cell that has the keyboard, the way the keyboard types.
    // The delegate is asked first, as the keyboard asks it (a programmatic insertText does not).
    public func pressInCell(_ text: String) {
        for character in text {
            guard let view = activeCellView() else { return }
            let key = String(character)
            if cellShouldChange(view, view.selectedRange, key) { view.insertText(key) }
        }
    }

    // Backspace in the cell that has the keyboard, the way the keyboard deletes.
    public func backspaceInCell() {
        guard let view = activeCellView() else { return }
        var range = view.selectedRange
        if range.length == 0 {
            if range.location == 0 { return view.deleteBackward() }
            range = NSRange(location: range.location - 1, length: 1)
        }
        if cellShouldChange(view, range, "") { view.deleteBackward() }
    }

    // A hardware key in the cell that has the keyboard.
    @discardableResult
    public func keyInCell(_ name: String) -> Bool {
        guard let view = activeCellView() else { return false }
        return cellKey(name, in: view)
    }

    // A key press the way the keyboard delivers it: the delegate is asked, then the text
    // view changes its own text.
    public func press(_ text: String) {
        for character in text {
            let key = String(character)
            if textView(textView, shouldChangeTextIn: textView.selectedRange, replacementText: key) {
                textView.insertText(key)
            }
            flush()
        }
    }

    // Forward delete as UIKit does it with nothing to stop it: the next character, through the
    // delegate.
    public func deleteForward() {
        var range = textView.selectedRange
        if range.length == 0 {
            guard range.location < textView.textStorage.length else { return }
            // Never a part of an emoji.
            range = (textView.textStorage.string as NSString).rangeOfComposedCharacterSequence(at: range.location)
        }
        if textView(textView, shouldChangeTextIn: range, replacementText: ""),
            let from = textView.position(from: textView.beginningOfDocument, offset: range.location),
            let to = textView.position(from: from, offset: range.length), let span = textView.textRange(from: from, to: to)
        {
            textView.replace(span, withText: "")
        }
        flush()
    }

    // A selection made by touch in the page's text, from `anchor` to `head`; the text view holds
    // no direction, so a backward one is read back forward. False when an end is in a grid cell.
    @discardableResult
    public func selectNatively(_ anchor: Point, _ head: Point) -> Bool {
        guard let a = index(anchor.block), let h = index(head.block), blocks[a].gridCell == nil, blocks[h].gridCell == nil,
            let from = offset(anchor), let to = offset(head)
        else { return false }
        // A touch commits what an input method has marked, before anything is selected.
        if textView.markedTextRange != nil { textView.unmarkText() }
        if activeCellView() != nil { textView.becomeFirstResponder() }
        activeCell = nil
        unbindCell()
        textView.selectedRange = NSRange(location: min(from, to), length: abs(to - from))
        syncSelection()
        return true
    }

    // A point's offset in the page's text.
    func textOffset(_ point: Point) -> Int? { offset(point) }

    // The text a block shows: the page's text, or for a grid cell its grid's.
    func shownText(_ index: Int) -> String? {
        // A cell's text is shown only by its grid; the page's text has placeholders there.
        guard blocks.indices.contains(index) else { return nil }
        if blocks[index].gridCell != nil { return decorations.cellText(blocks[index].key) }
        let storage = textView.textStorage
        guard start(index) + lengths[index] <= storage.length else { return nil }
        return storage.attributedSubstring(from: NSRange(location: start(index), length: lengths[index])).string
    }

    public func backspace() {
        var range = textView.selectedRange
        if range.length == 0 {
            if range.location == 0 { return textView.deleteBackward() }
            range = NSRange(location: range.location - 1, length: 1)
        }
        if textView(textView, shouldChangeTextIn: range, replacementText: "") { textView.deleteBackward() }
        flush()
    }

    public func caret(block index: Int, offset: Int, length: Int = 0) {
        guard blocks.indices.contains(index) else { return }
        if activeCellView() != nil { textView.becomeFirstResponder() }
        activeCell = nil
        textView.selectedRange = NSRange(location: start(index) + offset, length: length)
        syncSelection()
    }

    public func caretAtEnd(of index: Int) {
        guard blocks.indices.contains(index) else { return }
        caret(block: index, offset: lengths[index])
    }

    public func bold(at offset: Int, in index: Int) -> Bool {
        let font = textView.textStorage.attribute(.font, at: start(index) + offset, effectiveRange: nil) as? UIFont
        return font?.fontDescriptor.symbolicTraits.contains(.traitBold) ?? false
    }

    // The rectangle of a block's text in the text view, and of a character in it.
    public func rect(block index: Int, offset: Int = 0, length: Int = 1) -> CGRect {
        guard let from = textView.position(from: textView.beginningOfDocument, offset: start(index) + offset),
            let to = textView.position(from: from, offset: length), let range = textView.textRange(from: from, to: to)
        else { return .null }
        return textView.selectionRects(for: range).reduce(CGRect.null) { $0.union($1.rect) }
    }

    public func attribute(_ key: NSAttributedString.Key, block index: Int, offset: Int = 0) -> Any? {
        textView.textStorage.attribute(key, at: start(index) + offset, effectiveRange: nil)
    }

    // The views laid over the text: markers ("m" + container key), bars ("b"), callout fills ("f").
    public var overlays: [String: UIView] { decorations.drawn() }

    public var decorationPasses: Int { decorations.passes }

    // Whether the text on screen, the blocks the adapter holds and the engine agree.
    public func mismatch() -> String? {
        finishOpening()
        let engineBlocks = engine.snapshot().blocks
        if engineBlocks.count != blocks.count {
            return "\(blocks.count) blocks held, \(engineBlocks.count) in the engine"
        }
        let storage = textView.textStorage.string as NSString
        guard !blocks.isEmpty else { return storage.length == 0 ? nil : "text and no page" }
        var start = 0
        for (index, block) in blocks.enumerated() {
            let wanted = engineBlocks[index]
            guard start + lengths[index] <= storage.length else { return "block \(index) runs past the text" }
            if self.start(index) != start { return "block \(index) starts at \(self.start(index)), not \(start)" }
            if self.index(block.key) != index { return "block \(index) is found at \(String(describing: self.index(block.key)))" }
            let shown = storage.substring(with: NSRange(location: start, length: lengths[index]))
            let expected = wanted.gridCell != nil ? Self.hidden(wanted.text) : wanted.text
            if block.key != wanted.key || block.text != wanted.text || shown != expected {
                return "block \(index): shows \"\(shown)\", engine has \"\(wanted.text)\""
            }
            if wanted.gridCell != nil, let drawn = decorations.cellText(wanted.key), drawn != wanted.text {
                return "cell \(index): its grid shows \"\(drawn)\", engine has \"\(wanted.text)\""
            }
            if wanted.gridCell == nil, let wrong = misformatted(wanted, at: start) {
                return "block \(index) offset \(wrong): bold or italic differs from the engine's"
            }
            start += lengths[index] + 1
        }
        if start - 1 != storage.length { return "the text is \(storage.length) long, the blocks \(start - 1)" }
        return nil
    }

    // The first offset whose bold or italic on screen is not what the engine's runs say.
    private func misformatted(_ block: Block, at start: Int) -> Int? {
        guard block.kind == "text", !block.code else { return nil }
        let storage = textView.textStorage
        let base = styles.font(styles.shape(block, next: nil).font).fontDescriptor.symbolicTraits
        for offset in 0..<block.length {
            let marks = block.runs.first { $0.from <= offset && offset < $0.to }?.marks.map(\.type) ?? []
            if block.atoms.contains(where: { $0.at == offset }) { continue }
            guard let font = storage.attribute(.font, at: start + offset, effectiveRange: nil) as? UIFont else { continue }
            let traits = font.fontDescriptor.symbolicTraits
            let bold = marks.contains("bold") || base.contains(.traitBold)
            let italic = marks.contains("italic")
            if traits.contains(.traitBold) != bold || traits.contains(.traitItalic) != italic { return offset }
        }
        return nil
    }

    // For an app that changed the insets: draws the markers again.
    public func refreshGutter() {
        decorations.invalidate()
    }

    // The room above and below the text. When the room above changes, what is being read or written
    // stays where it is on screen; only at the top of the page does the text move with its head.
    public func setInsets(top: CGFloat, bottom: CGFloat) {
        let old = topInset
        guard old != top || textView.textContainerInset.bottom != bottom else { return }
        let offset = textView.contentOffset
        topInset = top
        textView.textContainerInset.bottom = bottom
        makeRoomForFirst()
        decorations.invalidate()
        guard old != top, textView.window != nil else { return }
        textView.layoutIfNeeded()
        let stays = isEditing || offset.y >= old
        let wanted = max(-textView.adjustedContentInset.top, offset.y + (stays ? top - old : 0))
        if textView.contentOffset.y != wanted { textView.contentOffset.y = wanted }
    }

    // Where the page starts, under what lies over the text view's top.
    public private(set) var topInset: CGFloat = 16

    // TextKit leaves out the space before the first paragraph, where a table or a callout's edge and
    // title are drawn.
    private func makeRoomForFirst() {
        var room: CGFloat = 0
        if let first = blocks.first, first.gridCell != nil || first.containers.contains(where: { $0.style.fill != nil }) {
            room = styles.shape(first, next: next(0)).before
        }
        if textView.textContainerInset.top != topInset + room {
            textView.textContainerInset.top = topInset + room
            decorations.invalidate()
        }
    }

    // Lets a drag that starts on the page's head, a view beside the text view that lies over its top,
    // scroll the text. `area` is around both; `isHead` says whether a touched view is in the head;
    // `onDrag` that such a drag began, so what was pressed is let go. No area ends it.
    public func scrolls(from area: UIView?, isHead: @escaping (UIView) -> Bool = { _ in false }, onDrag: @escaping () -> Void = {}) {
        headPan?.remove()
        headPan = area.map { HeadPan(scroll: textView, area: $0, isHead: isHead, began: onDrag) }
    }

    // For checks: each image on the page, "loaded", "failed" or "waiting".
    public var imageStates: [String] {
        var states: [String] = []
        let storage = textView.textStorage
        storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { value, _, _ in
            guard let attachment = value as? PlumeAttachment, case .image = attachment.content else { return }
            states.append(attachment.loadedSize != nil ? "loaded" : attachment.failed ? "failed" : "waiting")
        }
        return states
    }
}

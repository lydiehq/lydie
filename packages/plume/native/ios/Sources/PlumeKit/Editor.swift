import UIKit

// The adapter: one UITextView holding the whole document, blocks separated by "\n".
// The text view changes text inside a block by itself and the adapter reports what the text
// storage became. Anything that crosses a block is refused where UIKit asks first, and
// reconciled from the text storage where it does not.
public final class PlumeEditor: NSObject, UITextViewDelegate, NSTextStorageDelegate, UIGestureRecognizerDelegate {
    public let textView: PlumeTextView
    public let engine: Engine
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
    // Where the text view just deleted text itself, and the marks text typed there takes.
    private var carried: (block: String, offset: Int, marks: [MarkValue])?
    // The object whose one character is selected: drawn with a ring.
    private(set) weak var selectedObject: PlumeAttachment?
    private(set) var styles: Styles
    private(set) lazy var decorations = Decorations(editor: self)
    // After anything the toolbar shows may have changed.
    public var onChange: (() -> Void)?
    // After the document changed, from the keyboard or from a command.
    public var onDocumentChange: (() -> Void)?
    public var onScroll: ((CGFloat) -> Void)?
    // A tap on a link: an inline object's node type and attrs, or "link" and the mark's attrs.
    public var onOpenLink: ((_ type: String, _ attrs: [String: JSON]) -> Void)?
    // What a command asks of the host by name: "editLink" (Mod-k) with the link's href.
    public var onRequest: ((_ name: String, _ payload: JSON) -> Void)?
    // The engine threw. The view stays as it was; the next intent finds out whether the engine
    // is still in step (if not, it answers with the whole document).
    public var onError: ((String) -> Void)?
    // An unfinished `[[query` or `/query` before the caret, as the person types; nil when it ends.
    public var onTypeahead: ((Typeahead?) -> Void)?
    public private(set) var typeahead: Typeahead?
    // Shown on an empty page, in its first line.
    public var placeholder: String? {
        didSet { decorations.invalidate() }
    }
    // Where an image's `src` is loaded from; nil shows its alt text.
    public var imageURL: (String) -> URL? = PlumeEditor.url
    public var hasSelection: Bool { textView.selectedRange.length > 0 }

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
        textView.delegate = self
        textView.textStorage.delegate = self
        textView.engineUndo.editor = self
        textView.textContainerInset = UIEdgeInsets(top: 16, left: 16, bottom: 40, right: 16)
        textView.alwaysBounceVertical = true
        textView.keyboardDismissMode = .interactive
        textView.onBackspaceAtStart = { [weak self] in
            guard let self else { return }
            self.syncSelection()
            self.send(["type": "delete", "direction": "backward", "unit": "character"])
        }
        textView.onLayout = { [weak self] in self?.decorations.layout() }
        textView.onKey = { [weak self] name in self?.hardwareKey(name) ?? false }
        textView.onPaste = { [weak self] in self?.paste() }
        textView.onCopy = { [weak self] cut in self?.copy(cut: cut) }
        textView.onFormat = { [weak self] name in self?.command(name) }
        textView.onContentSize = { [weak self] in self?.restyleAll() }
        textView.onAccessibilityActions = { [weak self] in self?.accessibilityActions() ?? [] }
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.delegate = self
        tap.cancelsTouchesInView = false
        textView.addGestureRecognizer(tap)
    }

    public func load(doc: Any?) {
        var start = CFAbsoluteTimeGetCurrent()
        let snapshot = engine.open(doc: doc)
        openEngineMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
        start = CFAbsoluteTimeGetCurrent()
        show(snapshot)
        openViewMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
    }

    // `json` is the document as ProseMirror JSON.
    public func load(json: String) {
        var start = CFAbsoluteTimeGetCurrent()
        let snapshot = engine.open(json: json)
        openEngineMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
        start = CFAbsoluteTimeGetCurrent()
        show(snapshot)
        openViewMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
    }

    private func reportFailure() {
        guard let failure = engine.failure else { return }
        engine.failure = nil
        onError?(failure)
    }

    private func show(_ snapshot: Snapshot) {
        selection = snapshot.selection
        format = snapshot.format
        applying = true
        replaceAll(snapshot.blocks)
        applying = false
        pending = []
        deferred = []
        reportFailure()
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

    public func command(_ name: String, args: [String: Any]? = nil) {
        syncSelection()
        var intent: [String: Any] = ["type": "command", "name": name]
        if let args { intent["args"] = args }
        send(intent)
    }

    public func remote(_ text: String) {
        apply(engine.remote(text), setSelection: false)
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
    // (packages/plume/AGENTS.md). False leaves it to UIKit: not sent, or not handled.
    @discardableResult
    public func hardwareKey(_ name: String) -> Bool {
        guard wantsKey(name) else { return false }
        keysSent += 1
        return key(name)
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
        let anchor = Point(block: blocks[first].key, offset: 0)
        let head = Point(block: blocks[last].key, offset: lengths[last])
        send(["type": "select", "anchor": anchor.json, "head": head.json, "blocks": true])
    }

    public func paste(_ text: String? = UIPasteboard.general.string) {
        guard textView.isEditable, let text, !text.isEmpty else { return }
        syncSelection()
        send(["type": "paste", "text": text])
    }

    public func copy(cut: Bool) {
        let range = textView.selectedRange
        guard range.length > 0 else { return }
        UIPasteboard.general.string = (textView.textStorage.string as NSString).substring(with: range)
            .replacingOccurrences(of: "\u{FFFC}", with: "")
            .replacingOccurrences(of: "\u{2028}", with: "\n")
        guard cut, textView.isEditable else { return }
        syncSelection()
        send(["type": "delete", "direction": "backward", "unit": "character"])
    }

    // `decorations` are DecorationSpec objects: id, type, from, to (ProseMirror positions), attrs.
    public func decorate(group: String, _ decorations: [[String: Any]]) {
        let json = String(data: (try? JSONSerialization.data(withJSONObject: decorations)) ?? Data("[]".utf8), encoding: .utf8)!
        apply(engine.decorate(group: group, json: json), setSelection: false)
    }

    func event(_ name: String, block key: String) {
        send(["type": "event", "key": key, "name": name], setSelection: false)
    }

    public func toggle(container key: String) {
        send(["type": "event", "key": key, "name": "toggle"], setSelection: false)
    }

    // MARK: Drawing blocks

    private func next(_ index: Int) -> Block? {
        index + 1 < blocks.count ? blocks[index + 1] : nil
    }

    private func attributed(_ index: Int) -> NSAttributedString {
        let block = blocks[index]
        let shape = styles.shape(block, next: next(index))
        let base = styles.attributes(shape)
        let font = base[.font] as! UIFont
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
            string.addAttribute(
                .backgroundColor, value: Styles.color(decoration),
                range: NSRange(location: decoration.from, length: decoration.to - decoration.from))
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
            content: content, font: font, scale: styles.scale, label: label, link: link, imageURL: imageURL)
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

    func start(_ index: Int) -> Int {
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

    func locate(_ offset: Int) -> (index: Int, offset: Int) {
        guard !blocks.isEmpty else { return (0, 0) }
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

    private func index(_ key: String) -> Int? {
        if let index = keys[key], index < blocks.count, blocks[index].key == key { return index }
        guard keysValid < blocks.count else { return nil }
        for index in keysValid..<blocks.count { keys[blocks[index].key] = index }
        keysValid = blocks.count
        if let index = keys[key], blocks[index].key == key { return index }
        return nil
    }

    private func point(_ offset: Int) -> Point {
        let (index, inside) = locate(offset)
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
        guard !blocks.isEmpty else { return }
        let range = range ?? textView.selectedRange
        let read = SelectionRange(anchor: point(range.location), head: point(range.location + range.length))
        guard !same(read, selection) else { return }
        // The text view holds selected blocks as the range they cover; reading that back is
        // not a new selection.
        if let selection, selection.blocks, let a = offset(selection.anchor), let h = offset(selection.head),
            NSRange(location: min(a, h), length: abs(a - h)) == range
        { return }
        carried = nil
        let update = engine.dispatch(["type": "select", "anchor": read.anchor.json, "head": read.head.json])
        apply(update, setSelection: false)
    }

    // MARK: Applying what the engine answers

    private func apply(_ update: Update, setSelection: Bool) {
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
                            in: NSRange(location: start + text.from, length: text.to - text.from), with: text.insert)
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
        if setSelection && textView.markedTextRange == nil,
            let range = update.selection, let anchor = offset(range.anchor), let head = offset(range.head)
        {
            let wanted = NSRange(location: min(anchor, head), length: abs(anchor - head))
            if textView.selectedRange != wanted { textView.selectedRange = wanted }
        }
        applying = false
        let blocksSelected = update.selection?.blocks == true
        if blocksSelected != (textView.tintColor == .clear) {
            textView.tintColor = blocksSelected ? .clear : nil
            decorations.invalidate()
        }
        typingAttributes()
        noteObjectSelection()
        noteTypeahead()
        onChange?()
        if update.reset != nil || !update.patches.isEmpty { onDocumentChange?() }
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
        let block = blocks[index]
        let offset = selection.head.offset
        let marks =
            carried.flatMap { $0.block == block.key && $0.offset == offset ? $0.marks.map(\.type) : nil } ?? format.marks
        var attributes = styles.attributes(styles.shape(block, next: next(index)), marks: marks)
        if let decoration = block.decorations.first(where: { $0.from < offset && offset < $0.to }) {
            attributes[.backgroundColor] = Styles.color(decoration)
        }
        textView.typingAttributes = attributes
    }

    // MARK: What the text view did

    public func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        if applying || textView.markedTextRange != nil || blocks.isEmpty { return true }
        // On selected blocks every key is the engine's, and typed text replaces them.
        if let selection, selection.blocks {
            if text.isEmpty { send(["type": "key", "key": "Backspace"]) }
            else if text == "\n" { send(["type": "key", "key": "Enter"]) }
            else { send(["type": "edit", "from": selection.anchor.json, "to": selection.head.json, "text": text, "applied": false]) }
            return false
        }
        let from = point(range.location)
        let to = point(range.location + range.length)
        guard let index = index(from.block) else { return true }
        let block = blocks[index]
        let inside = from.block == to.block && block.kind == "text"
        if text == "\n" && !(inside && block.code) {
            syncSelection(range)
            send(["type": "split"])
            return false
        }
        if inside && (block.code || !text.contains("\n")) { return true }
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
        flushScheduled = false
        let changes = pending
        pending = []
        let marked = textView.markedTextRange != nil
        for (number, reported) in changes.enumerated() {
            guard let change = narrowed(reported) else { continue }
            let (index, inside) = locate(change.location)
            let block = blocks[index]
            let fits =
                block.kind == "text" && inside + change.oldLength <= lengths[index]
                && (block.code || !change.text.contains("\n"))
            let from = Point(block: block.key, offset: inside)
            guard fits else {
                // The text view changed more than one block. The engine is told, and the
                // view starts over from what the engine then holds.
                let to = point(change.location + change.oldLength)
                _ = engine.dispatch([
                    "type": "edit", "from": from.json, "to": to.json, "text": change.text, "applied": true,
                ])
                resyncs += 1
                show(engine.snapshot())
                return
            }
            let typedAt = change.oldLength == 0 ? carried.flatMap { $0.block == block.key && $0.offset == inside ? $0.marks : nil } : nil
            blocks[index] = editNatively(block, from: inside, to: inside + change.oldLength, text: change.text, marks: typedAt)
            lengths[index] = blocks[index].length
            invalidateStarts(from: index + 1)
            composing = marked
            edits += 1
            let update = engine.dispatch([
                "type": "edit", "from": from.json,
                "to": Point(block: block.key, offset: inside + change.oldLength).json,
                "text": change.text, "applied": true, "composing": marked,
            ])
            carried =
                change.text.isEmpty && change.oldLength > 0 ? (block.key, inside, marksAt(block, inside)) : nil
            if update.patches.isEmpty && update.reset == nil {
                quietEdits += 1
                decorations.invalidate()
                onDocumentChange?()
            }
            let moved = update.patches.contains { $0.text != nil || $0.type == "splice" }
            if moved && number < changes.count - 1 {
                resyncs += 1
                show(engine.snapshot())
                return
            }
            apply(update, setSelection: !marked)
        }
        if !marked { compositionEnded() }
    }

    // The text storage reports a wider range than what changed when it fixes attributes
    // next to the edit: typing at the end of a line arrives as "x\n" replacing "\n".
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
        guard length > 0, !blocks.isEmpty else { return "" }
        var result = ""
        let end = location + length
        var index = locate(location).index
        while index < blocks.count {
            let start = self.start(index)
            if start >= end { break }
            let text = (blocks[index].text as NSString).appending(index < blocks.count - 1 ? "\n" : "") as NSString
            let from = max(location, start) - start
            let to = min(end, start + text.length) - start
            if to > from { result += text.substring(with: NSRange(location: from, length: to - from)) }
            index += 1
        }
        return result
    }

    private func compositionEnded() {
        guard composing else { return }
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
            let index = index(selection.head.block), blocks[index].kind == "text", !blocks[index].code
        else { return nil }
        let text = blocks[index].text as NSString
        let caret = selection.head.offset
        guard caret <= text.length else { return nil }
        let start = max(0, caret - 80)
        let before = text.substring(with: NSRange(location: start, length: caret - start)) as NSString
        let open = before.range(of: "[[", options: .backwards)
        if open.location != NSNotFound {
            let query = before.substring(from: NSMaxRange(open))
            if query.rangeOfCharacter(from: Self.wikiStop) == nil, query.count <= 60 {
                return typeahead("[[", query, block: index, from: start + open.location, to: caret)
            }
        }
        let slash = before.range(of: "/", options: .backwards)
        guard slash.location != NSNotFound else { return nil }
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
            self?.editCell(block: cell.block, row: cell.row, column: cell.column, text: text)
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

    public func editCell(block key: String, row: Int, column: Int, text: String) {
        send(
            ["type": "event", "key": key, "name": "editCell", "payload": ["row": row, "column": column, "text": text]],
            setSelection: false)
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

    // Actions on what the caret is in, for VoiceOver: tick a task, open a link.
    private func accessibilityActions() -> [UIAccessibilityCustomAction] {
        var actions: [UIAccessibilityCustomAction] = []
        guard !blocks.isEmpty else { return actions }
        let (index, _) = locate(textView.selectedRange.location)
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
        textView.selectedRange = NSRange(location: start(index) + offset, length: length)
        syncSelection()
    }

    public func caretAtEnd(of index: Int) {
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
        let engineBlocks = engine.snapshot().blocks
        if engineBlocks.count != blocks.count {
            return "\(blocks.count) blocks held, \(engineBlocks.count) in the engine"
        }
        let storage = textView.textStorage.string as NSString
        var start = 0
        for (index, block) in blocks.enumerated() {
            let wanted = engineBlocks[index]
            guard start + lengths[index] <= storage.length else { return "block \(index) runs past the text" }
            if self.start(index) != start { return "block \(index) starts at \(self.start(index)), not \(start)" }
            if self.index(block.key) != index { return "block \(index) is found at \(String(describing: self.index(block.key)))" }
            let shown = storage.substring(with: NSRange(location: start, length: lengths[index]))
            if block.key != wanted.key || block.text != wanted.text || shown != wanted.text {
                return "block \(index): shows \"\(shown)\", engine has \"\(wanted.text)\""
            }
            if let wrong = misformatted(wanted, at: start) {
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

    // Kept for the Expo wrapper, which asks for markers again after changing insets.
    public func refreshGutter() {
        decorations.invalidate()
    }
}

import UIKit

public final class PlumeTextView: UITextView {
    var onBackspaceAtStart: (() -> Void)?

    // UIKit asks no delegate when there is nothing before the caret to delete, but the
    // engine may still have something to do: lift a list item, turn a heading into a paragraph.
    public override func deleteBackward() {
        if selectedRange.location == 0 && selectedRange.length == 0 {
            onBackspaceAtStart?()
            return
        }
        super.deleteBackward()
    }
}

// The adapter: one UITextView holding the whole document, blocks separated by "\n".
// The text view changes text inside a block by itself and the adapter reports what the text
// storage became. Anything that crosses a block is refused where UIKit asks first, and
// reconciled from the text storage where it does not.
public final class PlumeEditor: NSObject, UITextViewDelegate, NSTextStorageDelegate {
    static let step: CGFloat = 24

    public let textView: PlumeTextView
    public let engine: Engine
    public private(set) var blocks: [Block] = []
    private var lengths: [Int] = []
    private var selection: SelectionRange?
    public private(set) var format: FormatState?
    private var applying = false
    private var composing = false
    private var deferred = Set<String>()
    private var pending: [(location: Int, oldLength: Int, text: String)] = []
    private var flushScheduled = false
    private var gutter: [UIView] = []
    // After anything the toolbar shows may have changed.
    public var onChange: (() -> Void)?
    // After the document changed, from the keyboard or from a command.
    public var onDocumentChange: (() -> Void)?
    public var onScroll: ((CGFloat) -> Void)?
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
        super.init()
        textView.delegate = self
        textView.textStorage.delegate = self
        textView.textContainerInset = UIEdgeInsets(top: 16, left: 16, bottom: 40, right: 16)
        textView.alwaysBounceVertical = true
        textView.keyboardDismissMode = .interactive
        textView.onBackspaceAtStart = { [weak self] in
            guard let self else { return }
            self.syncSelection()
            self.send(["type": "delete", "direction": "backward", "unit": "character"])
        }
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
        show(engine.open(json: json))
    }

    private func show(_ snapshot: Snapshot) {
        blocks = snapshot.blocks
        lengths = blocks.map(\.length)
        selection = snapshot.selection
        format = snapshot.format
        applying = true
        textView.textStorage.setAttributedString(whole())
        applying = false
        pending = []
        deferred = []
        refreshGutter()
        onChange?()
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
        let update = engine.dispatch(intent)
        apply(update, setSelection: setSelection)
        return update
    }

    // MARK: Drawing blocks

    private func level(_ block: Block) -> Int {
        block.containers.reduce(0) { $0 + ($1.style.indent ?? 0) + ($1.style.bar == true ? 1 : 0) }
    }

    private func base(_ block: Block) -> [NSAttributedString.Key: Any] {
        let style = NSMutableParagraphStyle()
        let indent = CGFloat(level(block)) * Self.step
        style.firstLineHeadIndent = indent
        style.headIndent = indent
        style.paragraphSpacing = block.containers.isEmpty ? 8 : 3
        var font = UIFont.systemFont(ofSize: 17)
        if block.type == "heading" {
            let sizes: [CGFloat] = [28, 23, 20, 18, 17, 17]
            font = .systemFont(ofSize: sizes[min(max(block.attrs["level"]?.int ?? 1, 1), 6) - 1], weight: .bold)
            style.paragraphSpacingBefore = 10
        }
        if block.code { font = .monospacedSystemFont(ofSize: 14, weight: .regular) }
        var attributes: [NSAttributedString.Key: Any] = [
            .font: font, .paragraphStyle: style, .foregroundColor: UIColor.label,
        ]
        if block.code { attributes[.backgroundColor] = UIColor.secondarySystemBackground }
        return attributes
    }

    private func attributes(_ block: Block, marks: [String]) -> [NSAttributedString.Key: Any] {
        var attributes = base(block)
        var font = attributes[.font] as! UIFont
        var traits = font.fontDescriptor.symbolicTraits
        for mark in marks {
            switch mark {
            case "bold": traits.insert(.traitBold)
            case "italic": traits.insert(.traitItalic)
            case "strike": attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            case "highlight": attributes[.backgroundColor] = UIColor.systemYellow.withAlphaComponent(0.4)
            case "code":
                font = .monospacedSystemFont(ofSize: font.pointSize * 0.9, weight: .regular)
                attributes[.backgroundColor] = UIColor.secondarySystemBackground
            case "link":
                attributes[.foregroundColor] = UIColor.link
                attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
            default: break
            }
        }
        if let descriptor = font.fontDescriptor.withSymbolicTraits(traits.union(font.fontDescriptor.symbolicTraits)) {
            font = UIFont(descriptor: descriptor, size: font.pointSize)
        }
        attributes[.font] = font
        return attributes
    }

    private func attributed(_ block: Block) -> NSAttributedString {
        let base = self.base(block)
        if block.kind == "atom" {
            let rule = block.view?["kind"]?.string == "rule"
            let image = rule ? Self.rule() : Self.card(block.label ?? block.type, font: .systemFont(ofSize: 15))
            let string = NSMutableAttributedString(attachment: attachment(image, font: base[.font] as! UIFont))
            string.addAttributes(base, range: NSRange(location: 0, length: string.length))
            return string
        }
        let string = NSMutableAttributedString(string: block.text, attributes: base)
        for run in block.runs where run.to <= string.length {
            string.setAttributes(
                attributes(block, marks: run.marks.map(\.type)),
                range: NSRange(location: run.from, length: run.to - run.from))
        }
        // An inline object stays one character, drawn as a pill.
        for atom in block.atoms where atom.at < string.length {
            let range = NSRange(location: atom.at, length: 1)
            let font = string.attribute(.font, at: atom.at, effectiveRange: nil) as? UIFont ?? .systemFont(ofSize: 17)
            let text = atom.view["text"]?.string ?? atom.label
            string.addAttribute(.attachment, value: attachment(Self.pill(text, font: font), font: font), range: range)
        }
        return string
    }

    private func attachment(_ image: UIImage, font: UIFont) -> NSTextAttachment {
        let attachment = NSTextAttachment()
        attachment.image = image
        attachment.bounds = CGRect(x: 0, y: font.descender, width: image.size.width, height: image.size.height)
        return attachment
    }

    private static func rule() -> UIImage {
        let size = CGSize(width: 280, height: 13)
        return UIGraphicsImageRenderer(size: size).image { context in
            UIColor.separator.setFill()
            context.fill(CGRect(x: 0, y: 6, width: size.width, height: 1))
        }
    }

    private static func pill(_ text: String, font: UIFont) -> UIImage {
        let label = NSAttributedString(
            string: text, attributes: [.font: font.withSize(font.pointSize * 0.92), .foregroundColor: UIColor.link])
        let measured = label.size()
        let size = CGSize(width: ceil(measured.width) + 14, height: ceil(font.lineHeight))
        return UIGraphicsImageRenderer(size: size).image { _ in
            let box = UIBezierPath(roundedRect: CGRect(origin: .zero, size: size).insetBy(dx: 0.5, dy: 1), cornerRadius: size.height / 2)
            UIColor.secondarySystemBackground.setFill()
            box.fill()
            label.draw(at: CGPoint(x: 7, y: (size.height - measured.height) / 2))
        }
    }

    private static func card(_ text: String, font: UIFont) -> UIImage {
        let label = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: UIColor.secondaryLabel])
        let measured = label.size()
        let size = CGSize(width: min(ceil(measured.width) + 24, 320), height: ceil(measured.height) + 16)
        return UIGraphicsImageRenderer(size: size).image { _ in
            let box = UIBezierPath(roundedRect: CGRect(origin: .zero, size: size).insetBy(dx: 0.5, dy: 0.5), cornerRadius: 8)
            UIColor.secondarySystemBackground.setFill()
            box.fill()
            label.draw(in: CGRect(x: 12, y: 8, width: size.width - 24, height: measured.height))
        }
    }

    private func separator(after block: Block) -> NSAttributedString {
        NSAttributedString(string: "\n", attributes: base(block))
    }

    private func whole() -> NSAttributedString {
        let string = NSMutableAttributedString()
        for (index, block) in blocks.enumerated() {
            string.append(attributed(block))
            if index < blocks.count - 1 { string.append(separator(after: block)) }
        }
        return string
    }

    private func restyle(_ index: Int) {
        let block = blocks[index]
        guard block.kind == "text" else { return }
        let storage = textView.textStorage
        let start = self.start(index)
        let styled = attributed(block)
        guard start + styled.length <= storage.length else { return }
        styled.enumerateAttributes(in: NSRange(location: 0, length: styled.length)) { attributes, range, _ in
            storage.setAttributes(attributes, range: NSRange(location: start + range.location, length: range.length))
        }
        if index < blocks.count - 1 {
            storage.setAttributes(base(block), range: NSRange(location: start + styled.length, length: 1))
        }
    }

    // MARK: Offsets in the text view and points in the document

    private func start(_ index: Int) -> Int {
        var start = 0
        for block in 0..<index { start += lengths[block] + 1 }
        return start
    }

    private func locate(_ offset: Int) -> (index: Int, offset: Int) {
        var start = 0
        for index in 0..<lengths.count {
            let end = start + lengths[index]
            if offset <= end { return (index, offset - start) }
            start = end + 1
        }
        return (max(0, lengths.count - 1), lengths.last ?? 0)
    }

    private func index(_ key: String) -> Int? {
        blocks.firstIndex { $0.key == key }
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
        let update = engine.dispatch(["type": "select", "anchor": read.anchor.json, "head": read.head.json])
        apply(update, setSelection: false)
    }

    // MARK: Applying what the engine answers

    private func apply(_ update: Update, setSelection: Bool) {
        selection = update.selection
        format = update.format
        let storage = textView.textStorage
        applying = true
        if let reset = update.reset {
            blocks = reset
            lengths = blocks.map(\.length)
            storage.setAttributedString(whole())
            resyncs += 1
        } else if !update.patches.isEmpty {
            storage.beginEditing()
            for patch in update.patches {
                patchesApplied += 1
                if patch.type == "splice" {
                    splice(patch)
                } else if let block = patch.block, let index = index(block.key) {
                    let start = self.start(index)
                    if patch.whole == true {
                        storage.replaceCharacters(in: NSRange(location: start, length: lengths[index]), with: attributed(block))
                        blocks[index] = block
                        lengths[index] = block.length
                        continue
                    }
                    if let text = patch.text {
                        storage.replaceCharacters(
                            in: NSRange(location: start + text.from, length: text.to - text.from), with: text.insert)
                    }
                    blocks[index] = block
                    lengths[index] = block.length
                    // Changing attributes under marked text ends the composition on some keyboards.
                    if composing && patch.text == nil { deferred.insert(block.key) } else { restyle(index) }
                }
            }
            storage.endEditing()
        }
        if setSelection && textView.markedTextRange == nil,
            let range = update.selection, let anchor = offset(range.anchor), let head = offset(range.head)
        {
            let wanted = NSRange(location: min(anchor, head), length: abs(anchor - head))
            if textView.selectedRange != wanted { textView.selectedRange = wanted }
        }
        applying = false
        typingAttributes()
        refreshGutter()
        onChange?()
        if update.reset != nil || !update.patches.isEmpty { onDocumentChange?() }
    }

    private func splice(_ patch: Patch) {
        let storage = textView.textStorage
        var at = 0
        if let after = patch.after {
            guard let index = index(after) else { return }
            at = index + 1
        }
        let count = patch.remove?.count ?? 0
        if count > 0 {
            let from = start(at)
            let range: NSRange
            if at + count < blocks.count {
                range = NSRange(location: from, length: start(at + count) - from)
            } else {
                let begin = at > 0 ? from - 1 : 0
                range = NSRange(location: begin, length: storage.length - begin)
            }
            storage.replaceCharacters(in: range, with: "")
            blocks.removeSubrange(at..<(at + count))
            lengths.removeSubrange(at..<(at + count))
        }
        guard let insert = patch.insert, !insert.isEmpty else { return }
        let piece = NSMutableAttributedString()
        if at < blocks.count {
            for block in insert {
                piece.append(attributed(block))
                piece.append(separator(after: block))
            }
            storage.insert(piece, at: start(at))
        } else {
            for (index, block) in insert.enumerated() {
                if index > 0 {
                    piece.append(separator(after: insert[index - 1]))
                } else if let last = blocks.last {
                    piece.append(separator(after: last))
                }
                piece.append(attributed(block))
            }
            storage.insert(piece, at: storage.length)
        }
        blocks.insert(contentsOf: insert, at: at)
        lengths.insert(contentsOf: insert.map(\.length), at: at)
    }

    // What the next typed character looks like: the engine's active marks, so bold switched
    // on before typing shows at once.
    private func typingAttributes() {
        guard textView.markedTextRange == nil, let selection, let format,
            selection.anchor == selection.head, let index = index(selection.head.block),
            blocks[index].kind == "text"
        else { return }
        textView.typingAttributes = attributes(blocks[index], marks: format.marks)
    }

    // MARK: What the text view did

    public func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        if applying || textView.markedTextRange != nil || blocks.isEmpty { return true }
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
    }

    public func scrollViewDidScroll(_ scrollView: UIScrollView) {
        refreshGutter()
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
            let text = NSMutableString(string: block.text)
            text.replaceCharacters(in: NSRange(location: inside, length: change.oldLength), with: change.text)
            blocks[index].text = text as String
            lengths[index] = text.length
            composing = marked
            edits += 1
            let update = engine.dispatch([
                "type": "edit", "from": from.json,
                "to": Point(block: block.key, offset: inside + change.oldLength).json,
                "text": change.text, "applied": true, "composing": marked,
            ])
            if update.patches.isEmpty && update.reset == nil {
                quietEdits += 1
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
        guard length > 0 else { return "" }
        var result = ""
        var start = 0
        let end = location + length
        for (index, block) in blocks.enumerated() {
            let stop = start + lengths[index]
            if stop >= location && start < end {
                let text = (block.text as NSString).appending(index < blocks.count - 1 ? "\n" : "") as NSString
                let from = max(location, start) - start
                let to = min(end, stop + 1) - start
                if to > from && to <= text.length { result += text.substring(with: NSRange(location: from, length: to - from)) }
            }
            start = stop + 1
            if start >= end { break }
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
    }

    // MARK: Markers and bars, drawn over the text for the blocks on screen

    public func refreshGutter() {
        gutter.forEach { $0.removeFromSuperview() }
        gutter = []
        guard !blocks.isEmpty, textView.bounds.height > 0 else { return }
        let top = textView.contentOffset.y - 200
        let bottom = textView.contentOffset.y + textView.bounds.height + 200
        guard let first = textView.closestPosition(to: CGPoint(x: 20, y: max(0, top))),
            let last = textView.closestPosition(to: CGPoint(x: 20, y: bottom))
        else { return }
        let from = locate(textView.offset(from: textView.beginningOfDocument, to: first)).index
        let to = locate(textView.offset(from: textView.beginningOfDocument, to: last)).index
        guard from <= to else { return }
        for index in from...to where !blocks[index].containers.isEmpty { draw(index) }
    }

    private func draw(_ index: Int) {
        let block = blocks[index]
        let start = self.start(index)
        guard let head = textView.position(from: textView.beginningOfDocument, offset: start),
            let tail = textView.position(from: textView.beginningOfDocument, offset: start + lengths[index])
        else { return }
        let first = textView.caretRect(for: head)
        let last = textView.caretRect(for: tail)
        guard first.minY.isFinite, last.maxY.isFinite else { return }
        let left = textView.textContainerInset.left + textView.textContainer.lineFragmentPadding
        var level = 0
        for (depth, container) in block.containers.enumerated() {
            if container.style.bar == true {
                let bar = UIView(frame: CGRect(
                    x: left + CGFloat(level) * Self.step + 4, y: first.minY - 2,
                    width: 3, height: last.maxY - first.minY + 5))
                bar.backgroundColor = .separator
                bar.layer.cornerRadius = 1.5
                add(bar)
                level += 1
            }
            level += container.style.indent ?? 0
            guard let marker = container.style.marker, depth >= block.lead else { continue }
            let frame = CGRect(
                x: left + CGFloat(level - 1) * Self.step, y: first.minY,
                width: Self.step - 5, height: first.height)
            if marker.kind == "checkbox" {
                let key = container.key
                let button = UIButton(primaryAction: UIAction { [weak self] _ in
                    self?.send(["type": "event", "key": key, "name": "toggle"], setSelection: false)
                })
                button.setImage(UIImage(systemName: marker.checked == true ? "checkmark.square.fill" : "square"), for: .normal)
                button.frame = frame
                button.accessibilityLabel = marker.checked == true ? "Done" : "Not done"
                add(button)
            } else {
                let label = UILabel(frame: frame)
                label.text = marker.kind == "number" ? "\(marker.value ?? 1)." : "•"
                label.textAlignment = .right
                label.textColor = .secondaryLabel
                label.font = .systemFont(ofSize: 17)
                label.adjustsFontSizeToFitWidth = true
                add(label)
            }
        }
    }

    private func add(_ view: UIView) {
        textView.addSubview(view)
        gutter.append(view)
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
            let shown = storage.substring(with: NSRange(location: start, length: lengths[index]))
            if block.key != wanted.key || block.text != wanted.text || shown != wanted.text {
                return "block \(index): shows \"\(shown)\", engine has \"\(wanted.text)\""
            }
            start += lengths[index] + 1
        }
        if start - 1 != storage.length { return "the text is \(storage.length) long, the blocks \(start - 1)" }
        return nil
    }
}

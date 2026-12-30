import UIKit

// Undo and redo belong to the engine, whose history knows the document. UIKit asks the
// responder's undo manager for Cmd-Z, shaking and the three-finger gestures; this one registers
// nothing of the text view's own and sends the engine's commands.
final class EngineUndoManager: UndoManager {
    weak var editor: PlumeEditor?

    override init() {
        super.init()
        disableUndoRegistration()
    }

    override var canUndo: Bool { editor?.format?.canUndo ?? false }
    override var canRedo: Bool { editor?.format?.canRedo ?? false }
    override func undo() { editor?.command("undo") }
    override func redo() { editor?.command("redo") }
    override func undoNestedGroup() { undo() }
}

public final class PlumeTextView: UITextView {
    // No keyboard without a page to type on.
    var hasDocument: (() -> Bool)?
    var onBackspaceAtStart: (() -> Void)?
    var onLayout: (() -> Void)?
    var onSelectAll: (() -> Void)?
    var onKey: ((String) -> Bool)?
    // Whether an input method may write here now.
    var onCompose: ((_ text: String) -> Bool)?
    var onPaste: (() -> Void)?
    var takesImages: (() -> Bool)?
    var onCopy: ((_ cut: Bool) -> Void)?
    var onFormat: ((String) -> Void)?
    var onContentSize: (() -> Void)?
    var onAccessibilityActions: (() -> [UIAccessibilityCustomAction])?
    // Lazy: UITextView(usingTextLayoutManager:) creates the view through an initialiser that
    // skips Swift's property initialisers, and lazy storage starts out empty either way.
    private(set) lazy var engineUndo = EngineUndoManager()
    private lazy var taken = Set<UIPress>()

    public override var canBecomeFirstResponder: Bool {
        super.canBecomeFirstResponder && (hasDocument?() ?? true)
    }

    public override var undoManager: UndoManager? { engineUndo }

    // UIKit asks no delegate when there is nothing before the caret to delete, but the
    // engine may still have something to do: lift a list item, turn a heading into a paragraph.
    public override func deleteBackward() {
        if selectedRange.location == 0 && selectedRange.length == 0 {
            onBackspaceAtStart?()
            return
        }
        super.deleteBackward()
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        onLayout?()
    }

    public override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        if previous?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory {
            onContentSize?()
        }
    }

    public override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        if let markedText, !markedText.isEmpty, onCompose?(markedText) == false { return }
        super.setMarkedText(markedText, selectedRange: selectedRange)
    }

    // MARK: Hardware keys

    // The keys the editor wants go to the engine first (shortcuts, Tab, Escape, arrows where
    // the engine has a rule, every key on selected blocks); what it does not handle stays with
    // UIKit.
    public override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var rest = Set<UIPress>()
        for press in presses {
            if markedTextRange == nil, let key = press.key, let name = Self.name(key), onKey?(name) == true {
                taken.insert(press)
            } else {
                rest.insert(press)
            }
        }
        if !rest.isEmpty { super.pressesBegan(rest, with: event) }
    }

    public override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = presses.subtracting(taken)
        taken.subtract(presses)
        if !rest.isEmpty { super.pressesEnded(rest, with: event) }
    }

    public override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = presses.subtracting(taken)
        taken.subtract(presses)
        if !rest.isEmpty { super.pressesCancelled(rest, with: event) }
    }

    // A key as the engine's keymap names it ("Meta-Shift-7", "ArrowDown"), or nil for typed text,
    // which reaches the engine as text. The editor decides which of these it sends.
    static func name(_ key: UIKey) -> String? {
        let flags = key.modifierFlags
        let command = flags.contains(.command)
        let control = flags.contains(.control)
        let alt = flags.contains(.alternate)
        let shift = flags.contains(.shift)
        let code = key.keyCode.rawValue
        let base: String
        switch key.keyCode {
        case .keyboardTab: base = "Tab"
        case .keyboardReturnOrEnter: base = "Enter"
        case .keyboardEscape: base = "Escape"
        case .keyboardUpArrow: base = "ArrowUp"
        case .keyboardDownArrow: base = "ArrowDown"
        case .keyboardLeftArrow: base = "ArrowLeft"
        case .keyboardRightArrow: base = "ArrowRight"
        case .keyboardDeleteOrBackspace: base = "Backspace"
        case .keyboardDeleteForward: base = "Delete"
        default:
            guard command || control || alt else { return nil }
            if code >= UIKeyboardHIDUsage.keyboardA.rawValue && code <= UIKeyboardHIDUsage.keyboardZ.rawValue {
                base = String(UnicodeScalar(UInt8(97 + code - UIKeyboardHIDUsage.keyboardA.rawValue)))
            } else if code >= UIKeyboardHIDUsage.keyboard1.rawValue && code <= UIKeyboardHIDUsage.keyboard0.rawValue {
                base = String((code - UIKeyboardHIDUsage.keyboard1.rawValue + 1) % 10)
            } else if let character = key.charactersIgnoringModifiers.lowercased().first, !character.isWhitespace {
                base = String(character)
            } else {
                return nil
            }
        }
        return (alt ? "Alt-" : "") + (control ? "Ctrl-" : "") + (command ? "Meta-" : "") + (shift ? "Shift-" : "") + base
    }

    // MARK: The edit menu and its shortcuts

    public override func paste(_ sender: Any?) {
        if let onPaste { onPaste() } else { super.paste(sender) }
    }

    public override func copy(_ sender: Any?) {
        if let onCopy { onCopy(false) } else { super.copy(sender) }
    }

    public override func cut(_ sender: Any?) {
        if let onCopy { onCopy(true) } else { super.cut(sender) }
    }

    public override func selectAll(_ sender: Any?) {
        onSelectAll?()
        super.selectAll(sender)
    }

    public override func toggleBoldface(_ sender: Any?) { onFormat?("bold") }
    public override func toggleItalics(_ sender: Any?) { onFormat?("italic") }

    public override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        switch action {
        case #selector(toggleBoldface(_:)), #selector(toggleItalics(_:)): return isEditable
        case #selector(toggleUnderline(_:)): return false
        case #selector(paste(_:)):
            return isEditable && canPaste
        default: return super.canPerformAction(action, withSender: sender)
        }
    }

    var canPaste: Bool {
        let board = UIPasteboard.general
        return board.hasStrings || board.contains(pasteboardTypes: ["public.html"]) || (board.hasImages && takesImages?() == true)
    }

    public override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
        get { onAccessibilityActions?() ?? super.accessibilityCustomActions }
        set { super.accessibilityCustomActions = newValue }
    }
}

// Scrolls the text with a drag that starts on the page's head: a view beside the text view, over its
// top, whose touches never reach it. (Moving the text view's own pan to a view around both does not
// work: iOS lets it begin and the text view stays still.)
final class HeadPan: NSObject, UIGestureRecognizerDelegate {
    private weak var scroll: UIScrollView?
    private let isHead: (UIView) -> Bool
    private let began: () -> Void
    private lazy var pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
    private var from: CGFloat = 0
    private var velocity: CGFloat = 0
    private var link: CADisplayLink?

    init(scroll: UIScrollView, area: UIView, isHead: @escaping (UIView) -> Bool, began: @escaping () -> Void) {
        self.scroll = scroll
        self.isHead = isHead
        self.began = began
        super.init()
        pan.delegate = self
        pan.maximumNumberOfTouches = 1
        area.addGestureRecognizer(pan)
    }

    func remove() {
        stop()
        pan.view?.removeGestureRecognizer(pan)
    }

    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard let view = touch.view, isHead(view) else { return false }
        stop()
        return true
    }

    // Sideways is a swipe back, or the head's own.
    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        let velocity = pan.velocity(in: pan.view)
        return abs(velocity.y) > abs(velocity.x)
    }

    private func edges(_ scroll: UIScrollView) -> ClosedRange<CGFloat> {
        let inset = scroll.adjustedContentInset
        let top = -inset.top
        return top...max(top, scroll.contentSize.height + inset.bottom - scroll.bounds.height)
    }

    @objc private func panned(_ pan: UIPanGestureRecognizer) {
        guard let scroll else { return }
        let edges = edges(scroll)
        switch pan.state {
        case .began:
            from = scroll.contentOffset.y
            pan.setTranslation(.zero, in: pan.view)
            began()
        case .changed:
            let wanted = from - pan.translation(in: pan.view).y
            let inside = min(max(wanted, edges.lowerBound), edges.upperBound)
            scroll.contentOffset.y = inside + (wanted - inside) * 0.4
        case .ended:
            velocity = -pan.velocity(in: pan.view).y
            if edges.contains(scroll.contentOffset.y), abs(velocity) > 50 { return start() }
            settle(scroll, edges)
        default:
            settle(scroll, edges)
        }
    }

    private func settle(_ scroll: UIScrollView, _ edges: ClosedRange<CGFloat>) {
        guard !edges.contains(scroll.contentOffset.y) else { return }
        let y = min(max(scroll.contentOffset.y, edges.lowerBound), edges.upperBound)
        scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: y), animated: true)
    }

    private func start() {
        link?.invalidate()
        let link = CADisplayLink(target: self, selector: #selector(slow(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    private func stop() {
        link?.invalidate()
        link = nil
    }

    // As UIScrollView slows: its rate is per millisecond.
    @objc private func slow(_ link: CADisplayLink) {
        guard let scroll, !scroll.isTracking else { return stop() }
        let elapsed = CGFloat(link.targetTimestamp - link.timestamp)
        let edges = edges(scroll)
        let wanted = scroll.contentOffset.y + velocity * elapsed
        velocity *= pow(scroll.decelerationRate.rawValue, elapsed * 1000)
        scroll.contentOffset.y = min(max(wanted, edges.lowerBound), edges.upperBound)
        if abs(velocity) < 10 || !edges.contains(wanted) { stop() }
    }
}

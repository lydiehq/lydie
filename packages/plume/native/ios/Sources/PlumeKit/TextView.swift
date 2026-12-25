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
    var onBackspaceAtStart: (() -> Void)?
    var onLayout: (() -> Void)?
    var onKey: ((String) -> Bool)?
    var onPaste: (() -> Void)?
    var onCopy: ((_ cut: Bool) -> Void)?
    var onFormat: ((String) -> Void)?
    var onContentSize: (() -> Void)?
    var onAccessibilityActions: (() -> [UIAccessibilityCustomAction])?
    // Lazy: UITextView(usingTextLayoutManager:) creates the view through an initialiser that
    // skips Swift's property initialisers, and lazy storage starts out empty either way.
    private(set) lazy var engineUndo = EngineUndoManager()
    private lazy var taken = Set<UIPress>()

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

    public override func toggleBoldface(_ sender: Any?) { onFormat?("bold") }
    public override func toggleItalics(_ sender: Any?) { onFormat?("italic") }

    public override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        switch action {
        case #selector(toggleBoldface(_:)), #selector(toggleItalics(_:)): return isEditable
        case #selector(toggleUnderline(_:)): return false
        case #selector(paste(_:)):
            return isEditable && (UIPasteboard.general.hasStrings || UIPasteboard.general.contains(pasteboardTypes: ["public.html"]))
        default: return super.canPerformAction(action, withSender: sender)
        }
    }

    public override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
        get { onAccessibilityActions?() ?? super.accessibilityCustomActions }
        set { super.accessibilityCustomActions = newValue }
    }
}

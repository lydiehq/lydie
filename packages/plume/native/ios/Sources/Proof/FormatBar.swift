import UIKit

// The formatting bar of Lydie's phone app (apps/mobile/src/editor/EditorToolbar.tsx) above the
// keyboard, with a quote and a code block besides, so the proof can be judged by hand.
final class FormatBar: UIInputView {
    struct Item {
        let command: String
        var args: [String: Any]? = nil
        let label: String
        let symbol: String
        var active: (FormatState) -> Bool = { _ in false }
        var enabled: (FormatState) -> Bool = { _ in true }
    }

    private static func mark(_ name: String, _ label: String, _ symbol: String) -> Item {
        Item(command: name, label: label, symbol: symbol, active: { $0.marks.contains(name) })
    }

    // The innermost list or quote the caret is in, else the block, as the phone app's toolbar has it.
    private static func block(_ state: FormatState) -> String {
        if let wrapper = state.containers.last(where: { ["taskList", "orderedList", "bulletList", "blockquote"].contains($0) }) {
            return wrapper
        }
        guard let block = state.block else { return "paragraph" }
        return block.type == "heading" ? "heading\(block.attrs["level"]?.int ?? 1)" : block.type
    }

    private static func block(_ command: String, args: [String: Any]? = nil, is name: String, _ label: String, _ symbol: String) -> Item {
        Item(command: command, args: args, label: label, symbol: symbol, active: { block($0) == name })
    }

    static let groups: [[Item]] = [
        [
            Item(command: "undo", label: "Undo", symbol: "arrow.uturn.backward", enabled: { $0.canUndo }),
            Item(command: "redo", label: "Redo", symbol: "arrow.uturn.forward", enabled: { $0.canRedo }),
        ],
        [
            mark("bold", "Bold", "bold"),
            mark("italic", "Italic", "italic"),
            mark("strike", "Strikethrough", "strikethrough"),
        ],
        [
            block("heading", args: ["level": 1], is: "heading1", "Heading 1", "1.square"),
            block("heading", args: ["level": 2], is: "heading2", "Heading 2", "2.square"),
            block("bulletList", is: "bulletList", "Bulleted list", "list.bullet"),
            block("orderedList", is: "orderedList", "Numbered list", "list.number"),
            block("taskList", is: "taskList", "To-do list", "checklist"),
            block("blockquote", is: "blockquote", "Quote", "text.quote"),
            block("codeBlock", is: "codeBlock", "Code block", "chevron.left.forwardslash.chevron.right"),
        ],
        [
            Item(command: "outdent", label: "Outdent", symbol: "decrease.indent", enabled: { $0.can["outdent"] ?? false }),
            Item(command: "indent", label: "Indent", symbol: "increase.indent", enabled: { $0.can["indent"] ?? false }),
        ],
    ]

    static let hide = Item(command: "blur", label: "Hide keyboard", symbol: "keyboard.chevron.compact.down")

    var onCommand: ((Item) -> Void)?
    private(set) var buttons: [(Item, UIButton)] = []

    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 48), inputViewStyle: .keyboard)
        allowsSelfSizing = true
        let scroll = UIScrollView()
        scroll.showsHorizontalScrollIndicator = false
        let row = UIStackView()
        row.axis = .horizontal
        row.spacing = 14
        row.alignment = .center
        for group in Self.groups {
            let items = UIStackView(arrangedSubviews: group.map(button))
            items.spacing = 2
            row.addArrangedSubview(items)
        }
        scroll.addSubview(row)
        let hide = button(Self.hide)
        for view in [scroll, row, hide] as [UIView] { view.translatesAutoresizingMaskIntoConstraints = false }
        addSubview(scroll)
        addSubview(hide)
        NSLayoutConstraint.activate([
            heightAnchor.constraint(equalToConstant: 48),
            scroll.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            scroll.topAnchor.constraint(equalTo: topAnchor),
            scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
            scroll.trailingAnchor.constraint(equalTo: hide.leadingAnchor, constant: -4),
            hide.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            hide.centerYAnchor.constraint(equalTo: centerYAnchor),
            row.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            row.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            row.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            row.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            row.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor),
        ])
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    private func button(_ item: Item) -> UIButton {
        let button = UIButton(type: .system, primaryAction: UIAction { [weak self] _ in self?.onCommand?(item) })
        var configuration = UIButton.Configuration.plain()
        configuration.image = UIImage(systemName: item.symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 17))
        configuration.baseForegroundColor = .secondaryLabel
        configuration.background.cornerRadius = 8
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8)
        button.configuration = configuration
        button.accessibilityLabel = item.label
        button.configurationUpdateHandler = { button in
            var configuration = button.configuration
            configuration?.baseForegroundColor = !button.isEnabled ? .tertiaryLabel : button.isSelected ? .label : .secondaryLabel
            configuration?.background.backgroundColor = button.isSelected ? .tertiarySystemFill : .clear
            button.configuration = configuration
        }
        if item.command != "blur" { buttons.append((item, button)) }
        return button
    }

    func show(_ state: FormatState) {
        for (item, button) in buttons {
            let active = item.active(state)
            let enabled = item.enabled(state)
            if button.isSelected != active { button.isSelected = active }
            if button.isEnabled != enabled { button.isEnabled = enabled }
            button.accessibilityTraits = active ? [.button, .selected] : .button
        }
    }
}

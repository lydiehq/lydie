import LydieContracts
import SwiftUI

// What the "+" and the block button offer (js/phone/texts.ts, `editorTools`).
struct EditorTools: Decodable {
    struct Item: Decodable, Identifiable { let id: String, title: String, command: String, args: JSONValue? }
    struct Section: Decodable, Identifiable {
        let title: String, items: [Item]
        var id: String { title }
    }
    struct Kind: Decodable, Identifiable { let id: String, label: String }
    struct Action: Decodable, Identifiable { let id: String, label: String, command: String, args: JSONValue?, stays: Bool }
    let insert: [Section]
    let turnInto: [Kind]
    let actions: [Action]

    @MainActor static var known: EditorTools?

    static func symbol(_ id: String) -> String {
        switch id {
        case "paragraph": "textformat"
        case "heading1": "1.square"
        case "heading2": "2.square"
        case "heading3": "3.square"
        case "bulletList": "list.bullet"
        case "orderedList": "list.number"
        case "taskList": "checklist"
        case "toggle": "chevron.right"
        case "toggleHeading1", "toggleHeading2", "toggleHeading3": "chevron.right.square"
        case "blockquote": "text.quote"
        case "callout": "lightbulb"
        case "codeBlock": "chevron.left.forwardslash.chevron.right"
        case "mathBlock": "function"
        case "table": "tablecells"
        case "horizontalRule": "minus"
        case "duplicate": "plus.square.on.square"
        case "moveUp": "arrow.up"
        case "moveDown": "arrow.down"
        case "delete": "trash"
        default: "square"
        }
    }
}

// Over the keyboard: what to add, what to do with the block, then the formatting. The caret stays.
// A capsule that floats over the page, whose text fades out before it reaches the tools.
struct EditorBar: View {
    static let height = capsule + above + below
    private static let capsule: CGFloat = 48, above: CGFloat = 6, below: CGFloat = 8
    // How far over the bar the page begins to fade.
    private static let fade: CGFloat = 28

    let text: PageText
    @Environment(\.colorSchemeContrast) private var contrast
    // Whether tools have gone out of sight there: they fade towards it.
    @State private var hasLeft = false
    @State private var hasRight = false

    private struct Item { let command: String, label: String, symbol: String }
    private static let marks = [
        Item(command: "bold", label: "Bold", symbol: "bold"), Item(command: "italic", label: "Italic", symbol: "italic"),
        Item(command: "strike", label: "Strikethrough", symbol: "strikethrough"),
    ]
    private static let blocks = [
        Item(command: "heading1", label: "Heading 1", symbol: "1.square"), Item(command: "heading2", label: "Heading 2", symbol: "2.square"),
        Item(command: "bulletList", label: "Bulleted list", symbol: "list.bullet"), Item(command: "orderedList", label: "Numbered list", symbol: "list.number"),
        Item(command: "taskList", label: "To-do list", symbol: "checklist"),
    ]

    var body: some View {
        let format = text.format
        HStack(spacing: 0) {
            panelButton("Insert", "plus", .insert)
            panelButton("Block actions", "ellipsis", .block)
            ScrollView(.horizontal) {
                HStack(spacing: 0) {
                    button("Undo", "arrow.uturn.backward", isOff: !format.canUndo) { text.run("undo") }
                    button("Redo", "arrow.uturn.forward", isOff: !format.canRedo) { text.run("redo") }
                    ForEach(Self.marks, id: \.command) { item in button(item.label, item.symbol, isOn: format.marks.contains(item.command)) { text.run(item.command) } }
                    ForEach(Self.blocks, id: \.command) { item in button(item.label, item.symbol, isOn: format.block == item.command) { text.run(item.command) } }
                    button("Outdent", "decrease.indent", isOff: !format.canOutdent) { text.run("outdent") }
                    button("Indent", "increase.indent", isOff: !format.canIndent) { text.run("indent") }
                }
            }
            .scrollIndicators(.hidden)
            .onScrollGeometryChange(for: [Bool].self) { [$0.contentOffset.x > 1, $0.contentOffset.x + $0.containerSize.width < $0.contentSize.width - 1] } action: { (hasLeft, hasRight) = ($1[0], $1[1]) }
            .mask {
                HStack(spacing: 0) {
                    LinearGradient(colors: [hasLeft ? .clear : .black, .black], startPoint: .leading, endPoint: .trailing).frame(width: 28)
                    Color.black
                    LinearGradient(colors: [.black, hasRight ? .clear : .black], startPoint: .leading, endPoint: .trailing).frame(width: 28)
                }
            }
            .padding(.trailing, 6)
            if text.panel == nil { button("Hide keyboard", "keyboard.chevron.compact.down") { text.run("blur") } } else {
                button("Show the keyboard", "xmark") { text.panel = nil }
            }
        }
        .padding(.horizontal, 4).frame(height: Self.capsule)
        .clipShape(.capsule).modifier(BarGlass())
        .padding(.horizontal, 8).padding(.top, Self.above).padding(.bottom, Self.below)
        .background { scrim }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .accessibilityElement(children: .contain).accessibilityIdentifier("editor bar")
    }

    // The page's own colour. The list of pages to link to ends where the bar begins, and does not fade.
    private var scrim: some View {
        let isUnderList = text.suggestions != nil
        return LinearGradient(
            stops: [.init(color: Ink.surface.opacity(isUnderList ? 1 : 0), location: 0), .init(color: Ink.surface.opacity(isUnderList ? 1 : 0.85), location: 0.4), .init(color: Ink.surface, location: 0.75)],
            startPoint: .top, endPoint: .bottom
        )
        .padding(.top, isUnderList ? 0 : -Self.fade).allowsHitTesting(false).accessibilityHidden(true)
    }
    private func panelButton(_ label: String, _ symbol: String, _ panel: PageText.Panel) -> some View {
        button(label, symbol, isOn: text.panel == panel) { text.panel = text.panel == panel ? nil : panel }
    }
    private func button(_ label: String, _ symbol: String, isOn: Bool = false, isOff: Bool = false, action: @escaping () -> Void) -> some View {
        let isStrong = isOn && contrast == .increased
        return Button(action: action) {
            Image(systemName: symbol).font(.body).foregroundStyle(isStrong ? Ink.surface : isOff ? Ink.tertiary : Ink.text)
                .frame(width: 38, height: 36).background(isOn ? Ink.text.opacity(isStrong ? 1 : 0.14) : .clear, in: .rect(cornerRadius: 10, style: .continuous))
                .frame(width: 44, height: 44).contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(isOff)
        .accessibilityLabel(label).accessibilityAddTraits(isOn ? .isSelected : [])
        .accessibilityShowsLargeContentViewer { Label(label, systemImage: symbol) }
    }
}

// The system's glass, which answers to its settings for transparency and contrast; before it, a material.
private struct BarGlass: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) { content.glassEffect(.regular, in: .capsule) } else {
            content.background(.regularMaterial, in: .capsule).overlay { Capsule().strokeBorder(Ink.border) }.shadow(color: .black.opacity(0.12), radius: 10, y: 3)
        }
    }
}

// In the keyboard's place: every block there is, or what can be done with the one the caret is in.
struct EditorPanel: View {
    let text: PageText
    let panel: PageText.Panel
    @State private var tools = EditorTools.known

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                switch panel {
                case .insert:
                    if text.state.takesPhotos {
                        tiles("Media") {
                            ForEach(Photos.Source.here) { source in
                                tile(source.rawValue, source.label, symbol: source.symbol) {
                                    text.panel = nil
                                    text.addPhoto?(source)
                                }
                            }
                        }
                    }
                    tiles("Page") {
                        if let newPage = text.newPageInside { tile("page", "New page inside", symbol: "doc.badge.plus") { newPage() } }
                        if text.takesLinks {
                            tile("linkPage", "Link to page", symbol: "link") {
                                text.panel = nil
                                text.insert("[[")
                            }
                        }
                        tile("date", "Today's date", symbol: "calendar") {
                            text.panel = nil
                            let today = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: .now)
                            text.insert(String(format: "%04d-%02d-%02d", today.year!, today.month!, today.day!))
                        }
                    }
                    ForEach(tools?.insert ?? []) { section in
                        tiles(section.title) {
                            ForEach(section.items) { item in
                                tile(item.id, item.title) {
                                    text.panel = nil
                                    text.run(item.command, item.args)
                                }
                            }
                        }
                    }
                case .block:
                    tiles("Block") {
                        ForEach(tools?.actions ?? []) { action in
                            tile(action.id, action.label) {
                                if !action.stays { text.panel = nil }
                                text.run(action.command, action.args)
                            }
                        }
                    }
                    tiles("Turn into") {
                        ForEach(tools?.turnInto ?? []) { kind in
                            tile(kind.id, kind.label, isOn: text.format.block == kind.id) {
                                text.panel = nil
                                text.run("turnInto", .object(["type": .string(kind.id)]))
                            }
                        }
                    }
                }
            }
            .padding(16)
        }
        .task {
            guard tools == nil else { return }
            tools = try? await text.core.call("editorTools", JSONValue.null, as: EditorTools.self)
            EditorTools.known = tools
        }
    }

    private func tiles(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.footnote.weight(.medium)).foregroundStyle(Ink.secondary).accessibilityAddTraits(.isHeader)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 8)], spacing: 8, content: content)
        }
    }
    private func tile(_ id: String, _ label: String, symbol: String? = nil, isOn: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: symbol ?? EditorTools.symbol(id)).frame(width: 22).foregroundStyle(id == "delete" ? Ink.danger : Ink.secondary)
                Text(label).font(.subheadline).foregroundStyle(id == "delete" ? Ink.danger : Ink.text).lineLimit(1)
                Spacer(minLength: 0)
                if isOn { Image(systemName: "checkmark").font(.footnote.weight(.semibold)) }
            }
            .padding(.horizontal, 12).frame(minHeight: 44).background(Ink.elevated, in: .rect(cornerRadius: Row.radius, style: .continuous))
        }
        .buttonStyle(.plain).accessibilityLabel(label).accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

// Over the bar while `[[` is being typed.
struct SuggestionList: View {
    let text: PageText

    var body: some View {
        if let suggestions = text.suggestions, text.isEditing {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(suggestions.rows) { row in
                    Button { text.pick(row) } label: {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(row.title).font(.callout).foregroundStyle(Ink.text).lineLimit(1)
                            if let place = row.place { Text(place).font(.footnote).foregroundStyle(Ink.secondary).lineLimit(1) }
                        }
                        .padding(.horizontal, 20).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    }
                    .buttonStyle(PressStyle()).accessibilityIdentifier("suggestion:\(row.id)")
                }
                if let hint = suggestions.hint { Text(hint).font(.subheadline).foregroundStyle(Ink.secondary).padding(.horizontal, 20).frame(minHeight: 44) }
            }
            .padding(.vertical, 4).frame(maxWidth: .infinity, alignment: .leading).background(Ink.surface)
            .overlay(alignment: .top) { Rectangle().fill(Ink.border).frame(height: 1) }
        }
    }
}

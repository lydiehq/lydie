import SwiftUI

// A row to press: an inset, rounded ground while a finger is on it, and what is said as it comes down.
struct RowStyle: ButtonStyle {
    var depth = 0
    var isSelected = false
    var onPress: () -> Void = {}

    static func start(_ depth: Int) -> CGFloat { Row.pad + min(CGFloat(depth), Row.deepest) * Row.indent }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.leading, Self.start(depth)).padding(.trailing, Row.pad)
            .frame(maxWidth: .infinity, minHeight: Row.height, alignment: .leading)
            .background(
                configuration.isPressed ? Ink.rowPressed : isSelected ? Ink.rowSelected : Ink.surface, in: .rect(cornerRadius: Row.radius, style: .continuous)
            )
            .contentShape(.rect(cornerRadius: Row.radius, style: .continuous))
            .onChange(of: configuration.isPressed) { _, isPressed in if isPressed { onPress() } }
    }
}

private struct Prose: ViewModifier {
    @ScaledMetric(relativeTo: .body) private var spacing = 4
    func body(content: Content) -> some View { content.lineSpacing(spacing) }
}

extension View {
    // Words to read, not a label: lines about 1.4 of the text's size apart, where the system has 1.2.
    func prose() -> some View { modifier(Prose()) }
    // In a List, on the page's own ground and as wide as the rows' shape wants.
    func listed() -> some View {
        listRowInsets(EdgeInsets(top: 1, leading: Row.inset, bottom: 1, trailing: Row.inset))
            .listRowSeparator(.hidden).listRowBackground(Ink.surface)
    }
    func plainList() -> some View {
        listStyle(.plain).scrollContentBackground(.hidden).background(Ink.surface).environment(\.defaultMinListRowHeight, 1)
    }
}

// The heading of a part of a list, which closes it.
struct SectionHeading: View {
    let id: String
    let title: String
    let isCollapsed: Bool
    let onToggle: () -> Void
    var onAdd: (() -> Void)?

    var body: some View {
        HStack(spacing: 0) {
            Button(action: onToggle) {
                HStack(spacing: 6) {
                    Text(title).font(.subheadline.weight(.medium)).foregroundStyle(Ink.secondary).lineLimit(1)
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(Ink.tertiary).rotationEffect(.degrees(isCollapsed ? 0 : 90))
                    Spacer(minLength: 0)
                }
                .padding(.leading, Row.pad).frame(minHeight: Row.height).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(title).accessibilityValue(isCollapsed ? "collapsed" : "expanded").accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("section:\(id)")
            if let onAdd {
                Button(action: onAdd) { Image(systemName: "plus").font(.callout).foregroundStyle(Ink.secondary).frame(width: 48, height: Row.height).contentShape(.rect) }
                    .buttonStyle(.plain).accessibilityLabel("New page in \(title)")
            }
        }
        .padding(.top, 12)
    }
}

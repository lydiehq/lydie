import LydieContracts
import SwiftUI

// A button that looks pressed, and says when a finger comes down on it (`pressPage`).
struct PressStyle: ButtonStyle {
    // Of what is pressed: a card's own corners.
    var radius: CGFloat = 0
    var onPress: () -> Void = {}

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .pressed(configuration.isPressed, radius: radius)
            .onChange(of: configuration.isPressed) { _, isPressed in if isPressed { onPress() } }
    }
}

extension View {
    // Over it: a card has a ground of its own, which would hide what is behind.
    func pressed(_ isPressed: Bool, radius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return overlay { if isPressed { shape.fill(Ink.pressed).allowsHitTesting(false) } }.contentShape(shape)
    }
}

struct CheckMark: View {
    let isOn: Bool
    @ScaledMetric(relativeTo: .body) private var side = 20

    var body: some View {
        RoundedRectangle(cornerRadius: WebTheme.Radius.sm)
            .fill(isOn ? Ink.text : .clear)
            .strokeBorder(isOn ? Ink.text : Ink.tertiary, lineWidth: 1.5)
            .overlay { if isOn { Image(systemName: "checkmark").font(.system(size: side * 0.6, weight: .bold)).foregroundStyle(Ink.surface) } }
            .frame(width: min(side, 32), height: min(side, 32))
    }
}

// Values beside each other: on one line, what does not fit cut off, or on as many as they need.
struct Values: View {
    let values: [CollectionValue]
    var font = Font.footnote
    var wraps = false
    var isStrong = false

    var body: some View {
        if values.count == 1, !wraps { part(values[0]) } else {
            Flow(wraps: wraps) { ForEach(values, id: \.key) { part($0) } }.clipped()
        }
    }

    @ViewBuilder private func part(_ value: CollectionValue) -> some View {
        let isChip = value.color != nil || value.page
        Text(value.text)
            .font(font)
            .lineLimit(1)
            .foregroundStyle(value.color?.letters ?? (value.page || isStrong ? Ink.text : Ink.secondary))
            .padding(.horizontal, isChip ? 7 : 0)
            .padding(.vertical, 1)
            .background(value.color?.fill ?? (value.page ? Ink.pressed : .clear), in: .rect(cornerRadius: WebTheme.Radius.sm))
    }
}

struct Flow: Layout {
    var wraps: Bool
    private let gap: CGFloat = 6

    private func places(_ views: Subviews, width: CGFloat) -> (points: [CGPoint?], size: CGSize) {
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        let points = views.map { view -> CGPoint? in
            let size = view.sizeThatFits(.init(width: width, height: nil))
            if x > 0, x + size.width > width {
                guard wraps else { return nil }
                (x, y, line) = (0, y + line + gap, 0)
            }
            defer { (x, line, widest) = (x + size.width + gap, max(line, size.height), max(widest, x + size.width)) }
            return CGPoint(x: x, y: y)
        }
        return (points, CGSize(width: min(widest, width), height: y + line))
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        places(subviews, width: proposal.width ?? .infinity).size
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let points = places(subviews, width: bounds.width).points
        for (view, point) in zip(subviews, points) {
            // One that does not fit goes where the clip hides it.
            let at = point ?? CGPoint(x: 0, y: bounds.height + 1_000)
            view.place(at: CGPoint(x: bounds.minX + at.x, y: bounds.minY + at.y), proposal: .init(width: bounds.width, height: nil))
        }
    }
}

struct GroupHeader: View {
    let id: String
    let label: String
    let color: LydieColor?
    let count: Int
    var inset: CGFloat = 20
    // None where it cannot be closed.
    var isCollapsed: Bool?
    var onToggle: () -> Void = {}
    var onAdd: (() -> Void)?

    var body: some View {
        HStack(spacing: 0) {
            Button(action: onToggle) {
                HStack(spacing: 8) {
                    Text(label).font(.subheadline.weight(.semibold)).lineLimit(1)
                        .foregroundStyle(color?.letters ?? Ink.text)
                        .padding(.horizontal, color == nil ? 0 : 7)
                        .background(color?.fill ?? .clear, in: .rect(cornerRadius: WebTheme.Radius.sm))
                    Text("\(count)").font(.subheadline).monospacedDigit().foregroundStyle(Ink.secondary)
                    if let isCollapsed {
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Ink.tertiary)
                            .rotationEffect(.degrees(isCollapsed ? 0 : 90))
                    }
                    Spacer(minLength: 0)
                }
                .padding(.leading, inset).frame(maxHeight: .infinity)
            }
            .buttonStyle(PressStyle())
            .disabled(isCollapsed == nil)
            .accessibilityLabel("\(label), \(count)")
            .accessibilityValue(isCollapsed.map { $0 ? "collapsed" : "expanded" } ?? "")
            .accessibilityIdentifier("section:\(id)")
            if let onAdd {
                Button(action: onAdd) { Image(systemName: "plus").foregroundStyle(Ink.secondary).frame(width: 52).frame(maxHeight: .infinity) }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel("New page in \(label)")
            }
        }
    }
}

struct NewPageRow: View {
    var label = "New page"
    var inset: CGFloat = 20
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label("New page", systemImage: "plus").font(.subheadline).foregroundStyle(Ink.secondary)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(.horizontal, inset)
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(label)
    }
}

struct Message: View {
    let text: String?

    var body: some View {
        if let text {
            Text(text).font(.subheadline).foregroundStyle(Ink.secondary).multilineTextAlignment(.center).prose()
                .frame(maxWidth: .infinity).padding(.horizontal, 20).padding(.top, 40).accessibilityIdentifier("message")
        }
    }
}

struct WaitingBar: View {
    var width: CGFloat = 180
    var height: CGFloat = 12

    var body: some View { RoundedRectangle(cornerRadius: WebTheme.Radius.sm).fill(Ink.pressed).frame(width: width, height: height) }
}

// What stands where a view will be, once that takes a while: a shorter wait would flicker.
struct Waiting<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var isLate = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) { if isLate { content } }
            .accessibilityElement(children: .ignore).accessibilityLabel("Loading")
            .task {
                try? await Task.sleep(for: .milliseconds(150))
                isLate = true
            }
    }
}

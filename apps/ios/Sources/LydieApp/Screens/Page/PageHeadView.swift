import LydieContracts
import LydieLogic
import SwiftUI

// The cover, the icon, the title and the first properties of a page.
struct PageHeadView: View {
    let page: String
    let isNew: Bool
    let state: PageHeadState
    let dispatch: Dispatch<PageHeadAction>
    var onReturn: () -> Void = {}
    @ScaledMetric(relativeTo: .largeTitle) private var titleSize: CGFloat = 30

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let cover = state.cover { PageCover(page: page, cover: cover) }
            VStack(alignment: .leading, spacing: 8) {
                if let icon = state.icon { PageMark(icon: icon, isCollection: state.content == .collection, size: 40).accessibilityHidden(false).accessibilityIdentifier("icon") }
                if state.canEdit { PageTitleField(isNew: isNew, state: state, dispatch: dispatch, onReturn: onReturn) } else {
                    Text(state.title).font(.system(size: titleSize, weight: .bold)).foregroundStyle(Ink.text).textSelection(.enabled).accessibilityIdentifier("title")
                }
                if !state.properties.isEmpty || state.more != nil {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(state.properties) { PropertyLineRow(line: $0, actions: .init(head: dispatch)) }
                        if let more = state.more {
                            Button { dispatch(.showProperties) } label: {
                                HStack(spacing: 9) {
                                    Image(systemName: "chevron.down").font(.footnote.weight(.medium)).foregroundStyle(Ink.tertiary)
                                    Text(more).font(.subheadline).foregroundStyle(Ink.secondary)
                                }
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            }
                            .buttonStyle(PressStyle(radius: WebTheme.Radius.lg)).accessibilityIdentifier("more properties")
                        }
                    }
                }
            }
            .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 12)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct PageTitleField: View {
    let isNew: Bool
    let state: PageHeadState
    let dispatch: Dispatch<PageHeadAction>
    let onReturn: () -> Void
    @State private var text = ""
    // What was typed and has not come back in a State yet: that one would undo what was typed since.
    @State private var sent: [String] = []
    @FocusState private var isFocused: Bool
    @ScaledMetric(relativeTo: .largeTitle) private var titleSize: CGFloat = 30
    @Environment(\.scenePhase) private var phase

    var body: some View {
        TextField(state.placeholder, text: Binding(get: { text }, set: type), axis: .vertical)
            .font(.system(size: titleSize, weight: .bold)).foregroundStyle(Ink.text).submitLabel(.next).focused($isFocused)
            .accessibilityLabel("Title").accessibilityIdentifier("title").stillText()
            .onAppear {
                text = state.titleText
                if isNew { isFocused = true }
            }
            .onChange(of: state.titleText) { _, next in
                if let at = sent.firstIndex(of: next) { sent.removeFirst(at + 1) } else {
                    sent = []
                    text = next
                }
            }
            .onChange(of: isFocused) { if !isFocused { leave() } }
            // Leaving the app must not lose the last letters.
            .onChange(of: phase) { if phase != .active { leave() } }
    }

    private func type(_ next: String) {
        // Return ends the title and goes on in the text.
        if next.contains("\n"), next.replacing("\n", with: "") == text {
            isFocused = false
            return onReturn()
        }
        let next = String(next.replacing("\n", with: " ").prefix(255))
        guard next != text else { return }
        text = next
        sent.append(next)
        dispatch(.typeTitle(.init(text: next)))
    }
    private func leave() { dispatch(.leaveTitle) }
}

// As tall while an image loads, or cannot be found, as with it: the text below does not move.
struct PageCover: View {
    static let height = CGFloat(coverHeight)
    let page: String
    let cover: PageHeadCover
    @Environment(Shell.self) private var shell
    @State private var address: ImageAddress?

    var body: some View {
        ZStack {
            switch cover {
            case .fill(let fill):
                switch coverFill(fill.fill, colors: CoverFills.colors, gradients: Set(CoverFills.gradients.keys)) {
                case .color(let color): Color(light: color, dark: color)
                case .gradient(let name):
                    if let gradient = CoverFills.gradients[name] {
                        gradient.color
                        GradientLayers(layers: gradient.layers)
                    }
                // Of a newer version.
                case nil: Ink.pressed
                }
            case .image(let image):
                Ink.pressed
                switch address {
                case .url(let url):
                    AsyncImage(url: url) { loaded in CoverFit(position: image.position) { loaded.resizable() } } placeholder: { Color.clear }
                case .missing: Text("Cover not found: \(image.image)").font(.footnote).foregroundStyle(Ink.secondary).lineLimit(1).padding(.horizontal, 20)
                case .later, nil: Color.clear
                }
            case .unknown: Color.clear
            }
        }
        .frame(maxWidth: .infinity).frame(height: Self.height).clipped()
        .allowsHitTesting(false)
        .accessibilityElement().accessibilityLabel("Cover").accessibilityIdentifier("cover").accessibilityValue(value)
        .task(id: source) { if let source { address = await shell.source.image(page: page, src: source) } }
    }

    private var source: String? { if case .image(let image) = cover { image.image } else { nil } }
    private var value: String {
        switch cover {
        case .fill(let fill): fill.fill
        case .image(let image): image.image
        case .unknown: ""
        }
    }
}

// Fills its box, cut off at the edges, as CSS's `object-fit: cover`.
private struct CoverFit: Layout {
    let position: Double
    func sizeThatFits(proposal: ProposedViewSize, subviews _: Subviews, cache _: inout ()) -> CGSize { proposal.replacingUnspecifiedDimensions() }
    func placeSubviews(in box: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        guard let image = subviews.first else { return }
        // A resizable image says its own size when none is proposed.
        let own = image.sizeThatFits(.unspecified)
        guard own.width > 0, own.height > 0 else { return }
        let place = placeCover(imageWidth: own.width, imageHeight: own.height, boxWidth: box.width, boxHeight: box.height, position: position)
        image.place(at: CGPoint(x: box.minX + place.left, y: box.minY + place.top), proposal: .init(width: place.width, height: place.height))
    }
}

enum CoverGradient {
    // Colours as 0xrrggbbaa, and where from 0 to 1; sizes and places as parts of the box.
    case linear(degrees: Double, [(UInt32, Double)])
    case radial(width: Double, height: Double, x: Double, y: Double, [(UInt32, Double)])
}

// CSS's gradients, the first on top.
private struct GradientLayers: View {
    let layers: [CoverGradient]

    var body: some View {
        Canvas { context, size in
            for layer in layers.reversed() {
                let box = SwiftUI.Path(CGRect(origin: .zero, size: size))
                switch layer {
                case .linear(let degrees, let stops):
                    let angle = degrees * .pi / 180
                    let (x, y) = (sin(angle), -cos(angle))
                    let half = (abs(size.width * x) + abs(size.height * y)) / 2
                    let middle = CGPoint(x: size.width / 2, y: size.height / 2)
                    context.fill(
                        box,
                        with: .linearGradient(
                            gradient(stops), startPoint: CGPoint(x: middle.x - x * half, y: middle.y - y * half), endPoint: CGPoint(x: middle.x + x * half, y: middle.y + y * half)))
                case .radial(let width, let height, let x, let y, let stops):
                    var scaled = context
                    let (across, down) = (size.width * width, size.height * height)
                    scaled.translateBy(x: size.width * x, y: size.height * y)
                    scaled.scaleBy(x: 1, y: down / across)
                    scaled.fill(
                        SwiftUI.Path(CGRect(x: -size.width * x, y: -size.height * y * across / down, width: size.width, height: size.height * across / down)),
                        with: .radialGradient(gradient(stops), center: .zero, startRadius: 0, endRadius: across))
                }
            }
        }
    }
    private func gradient(_ stops: [(UInt32, Double)]) -> Gradient {
        Gradient(stops: stops.map { .init(color: Color(light: $0.0, dark: $0.0), location: $0.1) })
    }
}

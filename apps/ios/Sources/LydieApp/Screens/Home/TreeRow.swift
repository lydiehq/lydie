import LydieContracts
import LydieLogic
import SwiftUI

// The page that is being dragged, and where it would land (LydieLogic, `treeDrop`).
@MainActor @Observable
final class TreeDrag {
    var page: String?
    // What the system holds of it. It can ask twice for one drag, and lets go of either first.
    @ObservationIgnored var held = 0
    var target: TreeDrop?
    // How often a page was let go of over the list.
    var dropped: [String: Int] = [:]
    // Everything Home draws, and where what is on screen stands, down the window.
    @ObservationIgnored var items: [TreeItem] = []
    @ObservationIgnored var spots: [String: Spot] = [:]
    // Where the finger took the page.
    @ObservationIgnored var startX: CGFloat?

    func move(to point: CGPoint) {
        guard let page else { return }
        let from = startX ?? point.x
        startX = from
        let deeper = Int(((point.x - from) / Row.indent).rounded())
        let next = treeDrop(items, spots, id: page, y: point.y, deeper: deeper)
        if next != target { target = next }
    }
    func letGo() {
        held -= 1
        if held == 0 { end() }
    }
    func end() { (page, target, startX) = (nil, nil, nil) }
}

extension View {
    // An item of the tree's list, by its key there: it says where it is, and shows the line of a page that would
    // land at its edge.
    func treeSpot(_ key: String, _ drag: TreeDrag) -> some View { modifier(TreeSpot(key: key, drag: drag)) }
}

private struct TreeSpot: ViewModifier {
    let key: String
    let drag: TreeDrag

    private var line: (edge: TreeDrop.Edge, depth: Int)? {
        if case .line(let at, let edge, let depth)? = drag.target?.mark, at == key { (edge, depth) } else { nil }
    }

    func body(content: Content) -> some View {
        content
            .overlay(alignment: line?.edge == .top ? .top : .bottom) {
                if let line { Capsule().fill(Ink.text).frame(height: 3).padding(.leading, RowStyle.start(line.depth)).padding(.trailing, Row.pad) }
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { say($0) }
            .onDisappear { drag.spots[key] = nil }
            // The list moves its rows without their hearing of it: they say again where they are as a drag begins.
            .background {
                GeometryReader { geometry in Color.clear.onChange(of: drag.page) { if drag.page != nil { say(geometry.frame(in: .global)) } } }
            }
    }
    private func say(_ frame: CGRect) { drag.spots[key] = Spot(y: frame.minY, height: frame.height) }
}

struct TreeRow: View {
    let page: HomeEntry.Page
    let section: HomeSection
    let dispatch: Dispatch<HomeAction>
    let drag: TreeDrag

    // A favorite stands in its section too, but its place is in the tree.
    private var isInTree: Bool { section.kind == .pages }
    private var isTarget: Bool { isInTree && drag.target?.mark == .into(id: page.id) }

    var body: some View {
        HStack(spacing: 0) {
            Button { dispatch(.openPage(.init(page: page.id))) } label: {
                HStack(spacing: Row.gap) {
                    PageMark(icon: page.icon, isCollection: page.page == .collection)
                    Text(page.title).font(.body).foregroundStyle(Ink.text).lineLimit(1)
                    Spacer(minLength: page.expanded == nil ? 0 : 40)
                }
            }
            .buttonStyle(RowStyle(depth: page.depth, isSelected: isTarget, onPress: {
                // Of a drag that never began: a new press is another.
                drag.end()
                dispatch(.pressPage(.init(page: page.id)))
            }))
            .accessibilityLabel(page.title).accessibilityIdentifier("\(isInTree ? "page" : "favorite"):\(page.id)")
            .accessibilityAction(named: "Move up") { if isInTree { dispatch(.stepPage(.init(page: page.id, by: .up))) } }
            .accessibilityAction(named: "Move down") { if isInTree { dispatch(.stepPage(.init(page: page.id, by: .down))) } }
            .overlay(alignment: .trailing) { if let expanded = page.expanded { toggle(expanded) } }
        }
        .opacity(drag.page == page.id && drag.target != nil ? 0.4 : 1)
        .treeSpot(isInTree ? page.id : "favorite:\(page.id)", drag)
        .pageMenu(page.id, page.menu)
        .modifier(Draggable(isOn: isInTree, page: page.id, drag: drag))
    }

    private func toggle(_ expanded: Bool) -> some View {
        Button { dispatch(.togglePage(.init(page: page.id))) } label: {
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Ink.tertiary).rotationEffect(.degrees(expanded ? 90 : 0))
                .frame(width: 48, height: Row.height).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(expanded ? "Close \(page.title)" : "Show pages in \(page.title)").accessibilityValue(expanded ? "expanded" : "collapsed")
        .accessibilityIdentifier("toggle:\(page.id)")
    }
}

private struct Draggable: ViewModifier {
    let isOn: Bool
    let page: String
    let drag: TreeDrag

    func body(content: Content) -> some View {
        if isOn {
            content.onDrag {
                // The system can ask again as the finger moves off, and then asks the row it has reached: what was
                // taken up first stays what is dragged.
                let page = drag.page ?? page
                drag.page = page
                drag.target = nil
                drag.held += 1
                return Dragged(page, ended: { [weak drag] in drag?.letGo() })
            }
            // SwiftUI starts no second drag of a row that was dropped, unless it is a new one.
            .id(drag.dropped[page] ?? 0)
        } else { content }
    }
}

// Takes a page that is let go over the list. UIKit's, and always there: a system list keeps drops from its rows
// and from itself, and a layer that is added when a drag begins can come too late for it.
struct TreeDropLayer: UIViewRepresentable {
    let drag: TreeDrag
    let dispatch: Dispatch<HomeAction>

    func makeUIView(context: Context) -> Layer { Layer(drag: drag, dispatch: dispatch) }
    func updateUIView(_ layer: Layer, context: Context) { layer.dispatch = dispatch }

    final class Layer: UIView, UIDropInteractionDelegate {
        private let drag: TreeDrag
        var dispatch: Dispatch<HomeAction>

        init(drag: TreeDrag, dispatch: Dispatch<HomeAction>) {
            self.drag = drag
            self.dispatch = dispatch
            super.init(frame: .zero)
            addInteraction(UIDropInteraction(delegate: self))
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        // There while a page is dragged, until the system is done with it: then the next can be. The tests see a
        // view with a name also when it is no element.
        override var isAccessibilityElement: Bool { didSet { accessibilityIdentifier = isAccessibilityElement ? "dragging" : nil } }

        // Touches go through it to the list; a drag does not. Without a touch it is the drag that asks.
        override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { drag.page != nil && event?.type != .touches && super.point(inside: point, with: event) }

        func dropInteraction(_: UIDropInteraction, canHandle _: UIDropSession) -> Bool {
            isAccessibilityElement = drag.page != nil
            return drag.page != nil
        }
        func dropInteraction(_: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
            drag.move(to: session.location(in: window ?? self))
            return UIDropProposal(operation: drag.target == nil ? .cancel : .move)
        }
        func dropInteraction(_: UIDropInteraction, sessionDidExit _: UIDropSession) { drag.target = nil }
        func dropInteraction(_: UIDropInteraction, performDrop session: UIDropSession) {
            drag.move(to: session.location(in: window ?? self))
            guard let page = drag.page, let to = drag.target else { return }
            dispatch(.dropPage(.init(page: page, section: to.section, parent: to.parent, before: to.before, after: to.after)))
        }
        func dropInteraction(_: UIDropInteraction, sessionDidEnd _: UIDropSession) {
            if let page = drag.page { drag.dropped[page, default: 0] += 1 }
            drag.end()
            isAccessibilityElement = false
        }
    }
}

import LydieContracts
import SwiftUI

// The page that is being dragged, and where it would land.
@MainActor @Observable
final class TreeDrag {
    enum Zone { case before, into, after }
    var page: String?
    // Goes up with each drag: the system lets go of the one before when it likes.
    @ObservationIgnored var count = 0
    var target: (page: String, zone: Zone)?
    // How often a page was let go of over the list.
    var dropped: [String: Int] = [:]
    // The rows on screen, in the window's points.
    @ObservationIgnored var rows: [String: (page: HomeEntry.Page, section: HomeSection, frame: CGRect)] = [:]

    func zone(at point: CGPoint) -> (page: HomeEntry.Page, section: HomeSection, zone: Zone)? {
        guard let row = rows.values.first(where: { $0.frame.minY <= point.y && point.y < $0.frame.maxY + 2 }) else { return nil }
        let (y, height) = (point.y - row.frame.minY, row.frame.height)
        let edge = height * 0.28
        return (row.page, row.section, y < edge ? .before : y > height - edge ? .after : .into)
    }
}

struct TreeRow: View {
    let page: HomeEntry.Page
    let section: HomeSection
    let dispatch: Dispatch<HomeAction>
    let drag: TreeDrag

    // A favorite stands in its section too, but its place is in the tree.
    private var isInTree: Bool { section.kind == .pages }
    private var zone: TreeDrag.Zone? { drag.target?.page == page.id && isInTree ? drag.target?.zone : nil }

    var body: some View {
        HStack(spacing: 0) {
            Button { dispatch(.openPage(.init(page: page.id))) } label: {
                HStack(spacing: Row.gap) {
                    PageMark(icon: page.icon, isCollection: page.page == .collection)
                    Text(page.title).font(.body).foregroundStyle(Ink.text).lineLimit(1)
                    Spacer(minLength: page.expanded == nil ? 0 : 40)
                }
            }
            .buttonStyle(RowStyle(depth: page.depth, isSelected: zone == .into, onPress: {
                // Of a drag that never began: a new press is another.
                drag.page = nil
                dispatch(.pressPage(.init(page: page.id)))
            }))
            .accessibilityLabel(page.title).accessibilityIdentifier("\(isInTree ? "page" : "favorite"):\(page.id)")
            .accessibilityAction(named: "Move up") { if isInTree { dispatch(.stepPage(.init(page: page.id, by: .up))) } }
            .accessibilityAction(named: "Move down") { if isInTree { dispatch(.stepPage(.init(page: page.id, by: .down))) } }
            .overlay(alignment: .trailing) { if let expanded = page.expanded { toggle(expanded) } }
        }
        .opacity(drag.page == page.id && drag.target != nil ? 0.4 : 1)
        .overlay(alignment: zone == .before ? .top : .bottom) {
            if zone == .before || zone == .after { Capsule().fill(Ink.text).frame(height: 3).padding(.leading, RowStyle.start(page.depth)).padding(.trailing, Row.pad) }
        }
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { if isInTree { drag.rows[page.id] = (page, section, $0) } }
        .onChange(of: section) { if isInTree, let row = drag.rows[page.id] { drag.rows[page.id] = (page, section, row.frame) } }
        .onDisappear { if isInTree { drag.rows[page.id] = nil } }
        // The list moves its rows without their hearing of it: they say again where they are as a drag begins.
        .background {
            if isInTree {
                GeometryReader { geometry in
                    Color.clear.onChange(of: drag.page) { if drag.page != nil { drag.rows[page.id] = (page, section, geometry.frame(in: .global)) } }
                }
            }
        }
        .pageMenu(page.id)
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

extension HomeSection {
    // Where a page let go there would stand: its parent and the pages beside it.
    func place(_ zone: TreeDrag.Zone, of target: HomeEntry.Page, without dragged: String) -> (parent: String?, before: String?, after: String?) {
        if zone == .into { return (target.id, nil, nil) }
        let pages = pages
        guard let at = pages.firstIndex(where: { $0.id == target.id }) else { return (nil, nil, nil) }
        let parent = pages[..<at].last { $0.depth == target.depth - 1 }?.id
        // Its siblings: as deep as it, with nothing less deep between.
        let up = pages[..<at].reversed().prefix { $0.depth >= target.depth }.first { $0.depth == target.depth && $0.id != dragged }?.id
        let down = pages[(at + 1)...].prefix { $0.depth >= target.depth }.first { $0.depth == target.depth && $0.id != dragged }?.id
        return zone == .before ? (parent, target.id, up) : (parent, down, target.id)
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
                drag.count += 1
                return Dragged(page, ended: { [weak drag, count = drag.count] in
                    guard let drag, drag.count == count else { return }
                    (drag.page, drag.target) = (nil, nil)
                })
            }
            // SwiftUI starts no second drag of a row that was dropped, unless it is a new one.
            .id(drag.dropped[page] ?? 0)
        } else { content }
    }
}

// Nobody is told of a drag that is given up, but the system lets go of what was dragged.
private final class Dragged: NSItemProvider, @unchecked Sendable {
    private var ended: (@MainActor () -> Void)?

    convenience init(_ page: String, ended: @escaping @MainActor () -> Void) {
        self.init(object: page as NSString)
        self.ended = ended
    }
    deinit { if let ended { DispatchQueue.main.async { MainActor.assumeIsolated { ended() } } } }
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

        private func place(_ session: UIDropSession) -> (page: HomeEntry.Page, section: HomeSection, zone: TreeDrag.Zone)? {
            drag.zone(at: session.location(in: self.window ?? self))
        }
        func dropInteraction(_: UIDropInteraction, canHandle _: UIDropSession) -> Bool {
            isAccessibilityElement = drag.page != nil
            return drag.page != nil
        }
        func dropInteraction(_: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
            let next = place(session).flatMap { $0.page.id == drag.page ? nil : $0 }
            if drag.target?.page != next?.page.id || drag.target?.zone != next?.zone { drag.target = next.map { ($0.page.id, $0.zone) } }
            return UIDropProposal(operation: next == nil ? .cancel : .move)
        }
        func dropInteraction(_: UIDropInteraction, sessionDidExit _: UIDropSession) { drag.target = nil }
        func dropInteraction(_: UIDropInteraction, performDrop session: UIDropSession) {
            guard let dragged = drag.page, let to = place(session), to.page.id != dragged else { return }
            let (parent, before, after) = to.section.place(to.zone, of: to.page, without: dragged)
            dispatch(.dropPage(.init(page: dragged, section: to.section.id, parent: parent, before: before, after: after)))
        }
        func dropInteraction(_: UIDropInteraction, sessionDidEnd _: UIDropSession) {
            if let page = drag.page { drag.dropped[page, default: 0] += 1 }
            (drag.page, drag.target) = (nil, nil)
            isAccessibilityElement = false
        }
    }
}

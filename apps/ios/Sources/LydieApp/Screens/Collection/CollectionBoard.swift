import LydieContracts
import LydieLogic
import SwiftUI
import UniformTypeIdentifiers

// Where things are, for `showCards` and a drop: nothing is drawn from it, so nothing observes it.
@MainActor
private final class BoardPlaces {
    // By column, by card: in the column's own points.
    var cards: [String: [String: CGRect]] = [:]
    var columns: [String: CGRect] = [:]
    var shown: [String] = []

    // The cards on screen, the column in front first.
    func look(_ board: CollectionBody.Board, front: Int, height: CGFloat) -> [String]? {
        let ids = board.columns.dropFirst(front).prefix(2).flatMap { column -> [String] in
            guard let frame = columns[column.id], let cards = cards[column.id] else { return [] }
            return column.cards.map(\.id).filter { id in
                cards[id].map { $0.minY + frame.minY < height && $0.maxY + frame.minY > 0 } ?? false
            }
        }
        defer { shown = ids }
        return ids == shown ? nil : ids
    }
}

private struct LiftedCard: Equatable { let card: String, from: String }

// SwiftUI asks for what is dragged again with each frame and lets go of each answer at once: a drag is over when it
// has let go of all of them.
@MainActor
private final class Lifts { var held = 0 }

struct CollectionBoard<Head: View>: View {
    let board: CollectionBody.Board
    let dispatch: Dispatch<CollectionAction>
    @ViewBuilder let head: Head
    @State private var places = BoardPlaces()
    @State private var screen = CGSize(width: 390, height: 700)
    @State private var front = 0
    @State private var lifted: LiftedCard?
    @State private var lifts = Lifts()

    private var width: CGFloat { min(340, (screen.width * 0.8).rounded()) }

    var body: some View {
        ScrollView {
            head
            if board.phase == .empty || board.phase == .failed { Message(text: board.message) }
            if board.phase == .loading { Waiting { waiting } }
            ScrollView(.horizontal) {
                HStack(alignment: .top, spacing: 10) {
                    ForEach(board.columns) { column in
                        BoardColumn(board: board, column: column, lifted: $lifted, lifts: lifts, dispatch: dispatch) { places.cards[column.id, default: [:]][$0] = $1 }
                            .frame(width: width)
                            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("board")) } action: {
                                places.columns[column.id] = $0
                                look()
                            }
                    }
                }
                .scrollTargetLayout()
                .padding(.horizontal, 16)
                // Beside the last column and under a short one: the column that is nearest takes it.
                .frame(minWidth: screen.width, minHeight: screen.height * 0.6, alignment: .topLeading)
                .contentShape(.rect)
                .onDrop(of: [.text], delegate: BesideDrop(isOn: board.canMove, lifted: lifted, drop: drop))
            }
            .scrollTargetBehavior(.viewAligned)
            .scrollIndicators(.hidden)
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.x / (width + 10) } action: { _, at in
                front = max(0, Int(at.rounded()))
                look()
                dispatch(.showColumns(.init(last: max(0, Int((at - 0.1).rounded(.up))))))
            }
            .padding(.bottom, 120)
        }
        .coordinateSpace(.named("board"))
        .onGeometryChange(for: CGSize.self) { $0.size } action: { screen = $0 }
    }

    private func drop(_ card: String, _ from: String, _ point: CGPoint) {
        lifted = nil
        let columns = board.columns.map { column in
            LydieLogic.BoardColumn(
                id: column.id, cards: column.cards.compactMap { card in places.cards[column.id]?[card.id].map { BoardCard(id: card.id, y: $0.minY, height: $0.height) } })
        }
        guard let place = dropPlace(columns, step: width + 10, gap: 8, x: point.x - 16, y: point.y, card: card) else { return }
        dispatch(.dropCard(.init(card: card, from: from, to: columns[place.column].id, index: place.at)))
    }

    private func look() {
        if let ids = places.look(board, front: front, height: screen.height) { dispatch(.showCards(.init(ids: ids))) }
    }

    private var waiting: some View {
        HStack(alignment: .top, spacing: 10) {
            ForEach([3, 2], id: \.self) { count in
                VStack(alignment: .leading, spacing: 8) {
                    WaitingBar(width: 88, height: 18).padding(.vertical, 5)
                    ForEach(0..<count, id: \.self) { _ in WaitingCard(board: board) }
                }
                .padding(8).frame(width: width).background(Ink.sunken, in: .rect(cornerRadius: WebTheme.Radius.xl2))
            }
        }
        .padding(.leading, 16)
    }
}

private struct BoardColumn: View {
    let board: CollectionBody.Board
    let column: CollectionBoardColumn
    @Binding var lifted: LiftedCard?
    let lifts: Lifts
    let dispatch: Dispatch<CollectionAction>
    let onPlaced: (String, CGRect) -> Void
    @State private var frames: [String: CGRect] = [:]
    @State private var dropAt: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            GroupHeader(
                id: column.id, label: column.label, color: column.color, count: column.count, inset: 12,
                onAdd: board.canMove ? { dispatch(.newPage(.init(section: column.id))) } : nil
            )
            .frame(height: 44)
            VStack(spacing: 8) { ForEach(column.cards) { card($0) } }.padding(.horizontal, 8)
            if column.phase == .loading { Waiting { ForEach(0..<min(3, column.count), id: \.self) { _ in WaitingCard(board: board).padding(4) } } }
            if column.more > 0 {
                Button("Show more (\(column.more))") { dispatch(.showMore(.init(column: column.id))) }
                    .font(.subheadline.weight(.medium)).foregroundStyle(Ink.text).padding(.horizontal, 14).frame(minHeight: 44)
                    .accessibilityLabel("Show more in \(column.label)").accessibilityValue("\(column.more)")
            }
            if board.canMove { NewPageRow(label: "New page in \(column.label)", inset: 14) { dispatch(.newPage(.init(section: column.id))) } }
        }
        .padding(.bottom, 6)
        .background(column.tinted ? column.color?.fill ?? Ink.sunken : Ink.sunken, in: .rect(cornerRadius: WebTheme.Radius.xl2))
        .overlay(alignment: .top) { if let dropAt { DropLine().offset(y: line(dropAt)) } }
        .coordinateSpace(.named(column.id))
        .onDrop(of: [.text], delegate: ColumnDrop(isOn: board.canMove, lifted: lifted, place: place, at: $dropAt) { card, from, index in
            lifted = nil
            dispatch(.dropCard(.init(card: card, from: from, to: column.id, index: index)))
        })
    }

    @ViewBuilder private func card(_ card: CollectionCard) -> some View {
        let view = Button { dispatch(.openPage(.init(page: card.id))) } label: { CardFace(card: card, cover: board.cover) }
            .buttonStyle(PressStyle(radius: WebTheme.Radius.lg, onPress: { dispatch(.pressPage(.init(page: card.id))) }))
            .accessibilityLabel(([card.title] + card.lines.flatMap { $0.values.map(\.text) }).joined(separator: ", "))
            .accessibilityIdentifier("card:\(card.id)")
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(column.id)) } action: {
                frames[card.id] = $0
                onPlaced(card.id, $0)
            }
        if board.canMove {
            view.cardMenu(card.id, card.menu, radius: WebTheme.Radius.lg) {
                Button("Change \(board.groupName)…", systemImage: "rectangle.split.3x1") { dispatch(.chooseColumn(.init(card: card.id, from: column.id))) }
                Divider()
            }
            .onDrag {
                let lift = LiftedCard(card: card.id, from: column.id)
                if lifted != lift { lifted = lift }
                lifts.held += 1
                return Dragged(card.id, ended: {
                    lifts.held -= 1
                    if lifts.held == 0, lifted != nil { lifted = nil }
                })
            }
        } else { view.cardMenu(card.id, card.menu, radius: WebTheme.Radius.lg) }
    }

    private var others: [CGRect] { column.cards.filter { $0.id != lifted?.card }.compactMap { frames[$0.id] } }
    private func place(_ y: CGFloat) -> Int { others.firstIndex { $0.midY > y } ?? others.count }
    private func line(_ index: Int) -> CGFloat {
        others.indices.contains(index) ? others[index].minY - 5 : (others.last?.maxY ?? 44) + 3
    }
}

private struct DropLine: View {
    var body: some View { Capsule().fill(LydieColor.blue.mark).frame(height: 2).padding(.horizontal, 12) }
}

private struct ColumnDrop: DropDelegate {
    let isOn: Bool
    let lifted: LiftedCard?
    let place: (CGFloat) -> Int
    @Binding var at: Int?
    let drop: (_ card: String, _ from: String, _ index: Int) -> Void

    func validateDrop(info: DropInfo) -> Bool { isOn && lifted != nil }
    func dropUpdated(info: DropInfo) -> DropProposal? {
        let next = place(info.location.y)
        if at != next { at = next }
        return DropProposal(operation: .move)
    }
    func dropExited(info: DropInfo) { at = nil }
    func performDrop(info: DropInfo) -> Bool {
        at = nil
        guard let lifted else { return false }
        drop(lifted.card, lifted.from, place(info.location.y))
        return true
    }
}

private struct BesideDrop: DropDelegate {
    let isOn: Bool
    let lifted: LiftedCard?
    let drop: (_ card: String, _ from: String, _ point: CGPoint) -> Void

    func validateDrop(info: DropInfo) -> Bool { isOn && lifted != nil }
    func dropUpdated(info: DropInfo) -> DropProposal? { DropProposal(operation: .move) }
    func performDrop(info: DropInfo) -> Bool {
        guard let lifted else { return false }
        drop(lifted.card, lifted.from, info.location)
        return true
    }
}

private struct CardFace: View {
    let card: CollectionCard
    let cover: CollectionCover?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let cover, let image = card.image, let url = URL(string: image), url.scheme != nil {
                AsyncImage(url: url) { $0.resizable().aspectRatio(contentMode: cover.whole ? .fit : .fill) } placeholder: { Ink.pressed }
                    .frame(height: cover.height).frame(maxWidth: .infinity).clipped()
            }
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if let icon = card.icon { PageMark(icon: icon) }
                    Text(card.title).font(.subheadline.weight(.medium)).foregroundStyle(Ink.text).multilineTextAlignment(.leading)
                }
                ForEach(card.lines) { Values(values: $0.values, wraps: true) }
            }
            .padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        }
        .background(Ink.raised).clipShape(.rect(cornerRadius: WebTheme.Radius.lg))
        .overlay { RoundedRectangle(cornerRadius: WebTheme.Radius.lg).strokeBorder(Ink.border, lineWidth: 0.5) }
    }
}

private struct WaitingCard: View {
    let board: CollectionBody.Board
    @ScaledMetric(relativeTo: .body) private var scale = 1

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            WaitingBar()
            if board.lineCount > 0 { WaitingBar(width: 90, height: 10) }
        }
        .padding(12)
        .frame(maxWidth: .infinity, minHeight: (board.cover?.height ?? 0) + 22 + (21 + 24 * CGFloat(min(2, board.lineCount))) * scale, alignment: .topLeading)
        .background(Ink.raised, in: .rect(cornerRadius: WebTheme.Radius.lg))
    }
}

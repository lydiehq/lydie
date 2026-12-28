// Dragging a card on a board: the card under a finger, and where one would land. Places are in the board's own
// points: x from the first column, y from the columns' top. What a drop writes is the core's (`dropCard`).

public struct BoardCard: Equatable, Sendable {
    public var id: String
    public var y: Double
    public var height: Double
    public init(id: String, y: Double, height: Double) {
        self.id = id
        self.y = y
        self.height = height
    }
}

public struct BoardColumn: Equatable, Sendable {
    public var id: String
    public var cards: [BoardCard]
    public init(id: String, cards: [BoardCard]) {
        self.id = id
        self.cards = cards
    }
}

public struct CardUnder: Equatable, Sendable {
    public var index: Int
    public var column: String
    public var card: BoardCard
}

// `step`: from the left of a column to the left of the next.
public func cardAt(_ columns: [BoardColumn], step: Double, x: Double, y: Double) -> CardUnder? {
    let index = Int((x / step).rounded(.down))
    guard index >= 0, index < columns.count else { return nil }
    guard let card = columns[index].cards.first(where: { y >= $0.y && y < $0.y + $0.height }) else { return nil }
    return CardUnder(index: index, column: columns[index].id, card: card)
}

public struct DropPlace: Equatable, Sendable {
    public var column: Int
    // Its place among the column's other cards, as `dropCard` takes it.
    public var at: Int
    // Where to draw that; nil in an empty column.
    public var line: Double?
    public init(column: Int, at: Int, line: Double?) {
        self.column = column
        self.at = at
        self.line = line
    }
}

public func dropPlace(_ columns: [BoardColumn], step: Double, gap: Double, x: Double, y: Double, card: String) -> DropPlace? {
    if columns.isEmpty { return nil }
    let column = max(0, min(columns.count - 1, Int((x / step).rounded(.down))))
    let place = dropPlace(columns[column].cards, gap: gap, y: y, card: card)
    return DropPlace(column: column, at: place.at, line: place.line)
}

// The same in one column, for a view whose columns take their drops themselves.
public func dropPlace(_ cards: [BoardCard], gap: Double, y: Double, card: String) -> (at: Int, line: Double?) {
    let others = cards.filter { $0.id != card }
    let at = others.firstIndex { $0.y + $0.height / 2 > y } ?? others.count
    if at < others.count { return (at, others[at].y - gap / 2) }
    if let last = others.last { return (at, last.y + last.height + gap / 2) }
    return (at, nil)
}

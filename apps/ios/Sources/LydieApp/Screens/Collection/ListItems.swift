import LydieContracts
import SwiftUI

// A list or a table as one column of headings and rows, which is what `showItems` counts in, and where each
// of them is. `itemsOf` of the contract (collection/items.ts) once more, without an entry for each row.
struct ListItems: RandomAccessCollection, Equatable {
    enum Item: Identifiable, Equatable {
        case section(CollectionSection)
        case row(Int)

        enum ID: Hashable { case section(String), row(Int) }
        var id: ID {
            switch self {
            case .section(let section): .section(section.id)
            case .row(let position): .row(position)
            }
        }
    }
    private struct Part: Equatable {
        let section: CollectionSection?
        let first: Int
        let start: Int
        let rows: Int
    }

    private var parts: [Part] = []
    let endIndex: Int
    var startIndex: Int { 0 }

    init(grouped: Bool, total: Int, sections: [CollectionSection]) {
        guard grouped else {
            parts = [Part(section: nil, first: 0, start: 0, rows: total)]
            endIndex = total
            return
        }
        var at = 0
        for section in sections {
            let rows = section.collapsed ? 0 : section.count
            parts.append(Part(section: section, first: at, start: section.start, rows: rows))
            at += rows + 1
        }
        endIndex = at
    }

    subscript(index: Int) -> Item {
        // A search by halves: SwiftUI asks for every item of a list it makes, and there can be a thousand groups.
        var (low, high) = (0, parts.count - 1)
        while low < high {
            let middle = (low + high + 1) / 2
            if parts[middle].first <= index { low = middle } else { high = middle - 1 }
        }
        let part = parts[low]
        guard let section = part.section else { return .row(part.start + index) }
        return index == part.first ? .section(section) : .row(part.start + index - part.first - 1)
    }

    // The items that are at least partly between `top` and `top + height`, both from the first one's top.
    func onScreen(top: CGFloat, height: CGFloat, row: CGFloat, heading: CGFloat) -> Range<Int> {
        guard endIndex > 0, top + height > 0 else { return 0..<0 }
        func item(at y: CGFloat) -> Int {
            var top: CGFloat = 0
            for part in parts {
                let head = part.section == nil ? 0 : heading
                let bottom = top + head + CGFloat(part.rows) * row
                if y < bottom {
                    return part.first + (y < top + head ? 0 : (part.section == nil ? 0 : 1) + Int((y - top - head) / row))
                }
                top = bottom
            }
            return endIndex - 1
        }
        return item(at: Swift.max(0, top))..<item(at: top + height) + 1
    }
}

// Says which items are on screen as the list scrolls. `head`: how much stands above the first.
extension View {
    func saysItems(_ items: ListItems, head: CGFloat, row: CGFloat, heading: CGFloat, dispatch: Dispatch<CollectionAction>) -> some View {
        onScrollGeometryChange(for: Range<Int>.self) { geometry in
            items.onScreen(
                top: geometry.contentOffset.y + geometry.contentInsets.top - head, height: geometry.containerSize.height, row: row, heading: heading)
        } action: { _, shown in dispatch(.showItems(.init(start: shown.lowerBound, end: shown.upperBound))) }
    }
}

// The rows that have been read, each watched by itself: when the core tells of others, only those on screen that
// changed are drawn again, and not the list of all of them.
@MainActor
final class RowSlots<Row: Equatable> {
    @Observable final class Slot {
        fileprivate(set) var row: Row?
    }
    private var slots: [Int: Slot] = [:]
    private var items: ListItems?

    func slot(_ position: Int) -> Slot {
        if let known = slots[position] { return known }
        let made = Slot()
        slots[position] = made
        return made
    }
    // One that is no longer told of keeps what it had, to be there when it is scrolled back to; in a list that
    // is another one now, its place may be another row's.
    func take(_ rows: [Row], at position: (Row) -> Int, in items: ListItems) {
        let told = Dictionary(rows.map { (position($0), $0) }) { first, _ in first }
        if items != self.items {
            for (at, slot) in slots where told[at] == nil && slot.row != nil { slot.row = nil }
            self.items = items
        }
        for (at, row) in told {
            let slot = slot(at)
            if slot.row != row { slot.row = row }
        }
    }
}

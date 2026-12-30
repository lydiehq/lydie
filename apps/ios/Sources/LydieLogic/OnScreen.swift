// What of a collection is on screen, from the scroll offset and the heights alone.

public enum ListLine: Equatable, Sendable { case row, group }

// offsets[i]: where item i starts, below the head; the last one is where the list ends.
public func listOffsets(_ items: [ListLine], row: Double, group: Double) -> [Double] {
    prefixSums(items.map { $0 == .row ? row : group })
}

func prefixSums(_ widths: [Double]) -> [Double] {
    var sums = [0.0]
    for width in widths { sums.append(sums[sums.count - 1] + width) }
    return sums
}

// The last index i with offsets[i] <= x, or 0.
func indexAt(_ offsets: [Double], _ x: Double) -> Int {
    var low = 0
    var high = offsets.count - 1
    while low < high {
        let middle = (low + high + 1) / 2
        if offsets[middle] <= x { low = middle } else { high = middle - 1 }
    }
    return low
}

// The items at least partly between `top` and `top + height` of the list.
public func itemsOnScreen(_ offsets: [Double], top: Double, height: Double) -> Range<Int> {
    let count = offsets.count - 1
    if count <= 0 || top + height <= 0 { return 0..<0 }
    let start = min(count - 1, indexAt(offsets, max(0, top)))
    let end = min(count, indexAt(offsets, top + height) + 1)
    return start..<max(start + 1, end)
}

public struct CardPlace: Equatable, Sendable {
    public var y: Double
    public var height: Double
    public init(y: Double, height: Double) {
        self.y = y
        self.height = height
    }
}

// The cards between `top` and `top + height` of their column, in order. Cards differ in height, so their places
// are what was measured; one that was not is left out.
public func cardsOnScreen(_ ids: [String], _ places: [String: CardPlace], top: Double, height: Double) -> [String] {
    ids.filter { id in
        guard let place = places[id] else { return false }
        return place.y < top + height && place.y + place.height > top
    }
}

// The last column that is on screen by more than an edge, when each takes `step`.
public func columnAt(_ scrolled: Double, step: Double) -> Int {
    max(0, Int((scrolled / step - 0.1).rounded(.up)))
}

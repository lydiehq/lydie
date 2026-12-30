// What a chart's drawing takes besides its figures.

public struct ChartMark: Equatable, Sendable {
    public var label: String
    public var text: String
    public var value: Double
    public init(label: String, text: String, value: Double) {
        self.label = label
        self.text = text
        self.value = value
    }
}

// Which of a line's points to draw where there are more than can be told apart: of each stretch its lowest and
// highest, so a peak is never left out. `most` is at least 4.
public func thinned(_ values: [Double], most: Int) -> [Int] {
    if values.count <= most { return Array(values.indices) }
    let stretches = max(1, (most - 2) / 2)
    let stretch = (values.count - 2 + stretches - 1) / stretches
    var kept = [0]
    var start = 1
    while start < values.count - 1 {
        let end = min(values.count - 1, start + stretch)
        var low = start
        var high = start
        for i in start..<end {
            if values[i] < values[low] { low = i }
            if values[i] > values[high] { high = i }
        }
        kept.append(min(low, high))
        if low != high { kept.append(max(low, high)) }
        start += stretch
    }
    kept.append(values.count - 1)
    return kept
}

private let spoken = 12

// A drawing in words. A long one is told by its ends and its extremes.
public func spokenMarks(_ marks: [ChartMark]) -> String {
    func say(_ mark: ChartMark) -> String { "\(mark.label): \(mark.text)" }
    if marks.count <= spoken { return marks.map(say).joined(separator: ", ") }
    var lowest = marks[0]
    var highest = marks[0]
    for mark in marks {
        if mark.value < lowest.value { lowest = mark }
        if mark.value > highest.value { highest = mark }
    }
    return [
        "\(marks.count) points", "first \(say(marks[0]))", "lowest \(say(lowest))", "highest \(say(highest))", "last \(say(marks[marks.count - 1]))",
    ].joined(separator: ", ")
}

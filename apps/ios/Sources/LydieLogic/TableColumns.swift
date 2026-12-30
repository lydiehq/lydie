// The columns of a table on a phone: the title stands still at the left, the rest scrolls under it.

public enum ColumnType: Equatable, Sendable { case checkbox, number, uniqueId, date, select, status, other }

public struct TableColumns: Equatable, Sendable {
    public var title: Double
    public var widths: [Double]
    // offsets[i]: where column i starts, right of the title; the last one is where they end.
    public var offsets: [Double]
    public init(title: Double, widths: [Double], offsets: [Double]) {
        self.title = title
        self.widths = widths
        self.offsets = offsets
    }
}

// What the desktop gives a column nobody set (DEFAULT_WIDTH in packages/contract/src/collection/view-model.ts):
// wide for a phone.
public let defaultColumnWidth = 180.0
private let least = 80.0
private let titleLeast = 150.0
// Enough room is left beside the title to see that there is more.
private let titleShare = 0.52
private let columnShare = 0.7
// Wider columns than this at large text sizes would leave one on the screen.
private let mostScale = 1.5

private func narrow(_ type: ColumnType) -> Double {
    switch type {
    case .checkbox: 88
    case .number: 108
    case .uniqueId: 96
    case .date, .select, .status: 136
    case .other: 160
    }
}

public func tableColumns(titleWidth: Double, columns: [(type: ColumnType, width: Double?)], screen: Double, fontScale: Double) -> TableColumns {
    let scale = min(max(1, fontScale), mostScale)
    let most = screen * columnShare
    let widths = columns.map { column in
        let isSet = column.width != nil && column.width != defaultColumnWidth
        let wanted = isSet ? column.width! : narrow(column.type)
        return min(most, max(least, wanted) * scale).rounded()
    }
    let title = columns.isEmpty ? screen : max(titleLeast, min(titleWidth, screen * titleShare))
    return TableColumns(title: title.rounded(), widths: widths, offsets: prefixSums(widths))
}

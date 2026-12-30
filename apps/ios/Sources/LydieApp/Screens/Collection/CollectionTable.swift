import LydieContracts
import SwiftUI

// Rows and columns as on the desktop. One scroll view goes both ways; the page's head, the headings and the
// titles are held still sideways, as they are drawn, without a new layout.
struct CollectionTable<Head: View>: View {
    let table: CollectionBody.Table
    let dispatch: Dispatch<CollectionAction>
    @ViewBuilder let head: Head
    @State private var headHeight: CGFloat = 0
    @State private var slots = RowSlots<CollectionTableRow>()
    @State private var screen: CGFloat = 0
    // The columns near the screen, which are those drawn.
    @State private var near = 0..<4
    @ScaledMetric(relativeTo: .body) private var line = 22
    @ScaledMetric(relativeTo: .subheadline) private var headingLine = 20
    @ScaledMetric(relativeTo: .body) private var scale = 1

    private var rowHeight: CGFloat { max(44, (24 + line).rounded()) }
    private var heading: CGFloat { (26 + headingLine).rounded() }

    var body: some View {
        let items = ListItems(grouped: table.grouped, total: table.total, sections: table.sections)
        let widths = TableWidths(table, screen: screen, scale: scale)
        let drawn = near.clamped(to: 0..<table.columns.count)
        ScrollView([.horizontal, .vertical]) {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                head.frame(width: screen).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headHeight = $0 }.still()
                Section {
                    TableRows(
                        items: items, columns: table.columns, widths: widths, drawn: drawn, screen: screen, rowHeight: rowHeight, heading: heading,
                        canAdd: table.canAddToSection, slots: slots, dispatch: dispatch
                    )
                    VStack(spacing: 0) {
                        if table.phase == .loading { Waiting { ForEach(0..<8, id: \.self) { _ in WaitingRow(hasValues: false).frame(height: rowHeight) } } }
                        if table.canAdd { NewPageRow { dispatch(.newPage(.init())) } }
                        if items.isEmpty { Message(text: table.message) }
                    }
                    .frame(width: screen).still()
                } header: {
                    ColumnNames(table: table, widths: widths, dispatch: dispatch).frame(height: rowHeight)
                }
            }
            .frame(width: max(screen, widths.total), alignment: .leading)
            .padding(.bottom, 120)
        }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .scrollIndicators(.hidden)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { screen = $0 }
        .onScrollGeometryChange(for: Range<Int>.self) { widths.near($0.contentOffset.x, screen: $0.containerSize.width) } action: { near = $1 }
        .onChange(of: table.rows, initial: true) { slots.take(table.rows, at: \.position, in: items) }
        .saysItems(items, head: headHeight + rowHeight, row: rowHeight, heading: heading, dispatch: dispatch)
    }
}

// How wide each column is on a phone, and where it starts.
struct TableWidths: Equatable {
    let title: CGFloat
    let columns: [CGFloat]
    let starts: [CGFloat]
    var total: CGFloat { (starts.last ?? title) + (columns.last ?? 0) }

    init(_ table: CollectionBody.Table, screen: CGFloat, scale: CGFloat) {
        title = table.columns.isEmpty ? screen : max(150, min(table.titleWidth, screen * 0.52)).rounded()
        let scale = min(max(1, scale), 1.5)
        columns = table.columns.map { column in
            // 200 is what the desktop gives a column nobody set.
            let wanted = column.width.flatMap { $0 == 200 ? nil : $0 } ?? column.type.width
            return max(1, min(screen * 0.7, max(80, wanted) * scale)).rounded()
        }
        var at = title
        starts = columns.map { width in
            defer { at += width }
            return at
        }
    }

    // One more on either side than there is room for.
    func near(_ x: CGFloat, screen: CGFloat) -> Range<Int> {
        let first = columns.indices.first { starts[$0] + columns[$0] > x + title } ?? 0
        let last = columns.indices.last { starts[$0] < x + screen } ?? first
        return max(0, first - 1)..<max(first, min(columns.count, last + 2))
    }
}

extension LydiePropertyType {
    fileprivate var width: CGFloat {
        switch self {
        case .checkbox: 88
        case .number: 108
        case .uniqueId: 96
        case .date, .select, .status: 136
        default: 160
        }
    }
}

extension View {
    // Held at the screen's left edge while the rest scrolls sideways.
    fileprivate func still() -> some View {
        visualEffect { content, geometry in content.offset(x: max(0, -geometry.frame(in: .scrollView).minX)) }
    }
}

private struct ColumnNames: View {
    let table: CollectionBody.Table
    let widths: TableWidths
    let dispatch: Dispatch<CollectionAction>

    var body: some View {
        HStack(spacing: 0) {
            Text(table.titleName).font(.footnote).foregroundStyle(Ink.secondary).lineLimit(1)
                .padding(.leading, 20).padding(.trailing, 10)
                .frame(width: widths.title, alignment: .leading).frame(maxHeight: .infinity)
                .background(Ink.surface).overlay(alignment: .trailing) { Rule() }
                .accessibilityAddTraits(.isHeader).accessibilityIdentifier("column:title")
                .still().zIndex(1)
            ForEach(Array(zip(table.columns, widths.columns)), id: \.0.id) { column, width in
                Button { dispatch(.showOptions(.init(property: column.id))) } label: {
                    HStack(spacing: 6) {
                        Image(systemName: column.type.symbol).font(.caption).foregroundStyle(Ink.tertiary)
                        Text(column.name).font(.footnote).foregroundStyle(Ink.secondary).lineLimit(1)
                        if let sorted = column.sorted {
                            Image(systemName: sorted == .asc ? "arrow.up" : "arrow.down").font(.caption2.weight(.semibold)).foregroundStyle(Ink.secondary)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10).frame(width: width).frame(maxHeight: .infinity)
                }
                .buttonStyle(PressStyle())
                .disabled(column.type == .button)
                .overlay(alignment: .trailing) { Rule() }
                .accessibilityLabel(column.name + (column.sorted.map { $0 == .asc ? ", ascending" : ", descending" } ?? ""))
                .accessibilityIdentifier("column:\(column.id)")
            }
        }
        .background(Ink.surface)
        .overlay(alignment: .top) { Rule(isAcross: true) }
        .overlay(alignment: .bottom) { Rule(isAcross: true) }
    }
}

struct Rule: View {
    var isAcross = false
    @Environment(\.pixelLength) private var pixel

    var body: some View { Ink.border.frame(width: isAcross ? nil : pixel, height: isAcross ? pixel : nil) }
}

// The headings and rows, made again only when there are others: comparing thousands takes longer than a frame.
// Never with `.equatable()`: a lazy stack then makes all of them at once.
private struct TableRows: View, @MainActor Equatable {
    let items: ListItems
    let columns: [CollectionColumn]
    let widths: TableWidths
    let drawn: Range<Int>
    let screen: CGFloat
    let rowHeight: CGFloat
    let heading: CGFloat
    let canAdd: Bool
    let slots: RowSlots<CollectionTableRow>
    let dispatch: Dispatch<CollectionAction>

    static func == (a: Self, b: Self) -> Bool {
        a.items == b.items && a.columns == b.columns && a.widths == b.widths && a.drawn == b.drawn && a.screen == b.screen && a.rowHeight == b.rowHeight
            && a.heading == b.heading && a.canAdd == b.canAdd && a.slots === b.slots
    }

    var body: some View {
        ForEach(items) { item in
            switch item {
            case .section(let section):
                GroupHeader(
                    id: section.id, label: section.label, color: section.color, count: section.count, isCollapsed: section.collapsed,
                    onToggle: { dispatch(.toggleSection(.init(section: section.id))) },
                    onAdd: canAdd ? { dispatch(.newPage(.init(section: section.id))) } : nil
                )
                .frame(width: screen, height: heading).still()
            case .row(let position):
                TableRow(slot: slots.slot(position), columns: columns, widths: widths, drawn: drawn, dispatch: dispatch).frame(height: rowHeight)
            }
        }
    }
}

private struct TableRow: View {
    let slot: RowSlots<CollectionTableRow>.Slot
    let columns: [CollectionColumn]
    let widths: TableWidths
    let drawn: Range<Int>
    let dispatch: Dispatch<CollectionAction>

    private var row: CollectionTableRow? { slot.row }

    var body: some View {
        ZStack(alignment: .topLeading) {
            ForEach(drawn, id: \.self) { index in
                Group {
                    if let row, row.cells.indices.contains(index) { TableCell(row: row, column: columns[index], cell: row.cells[index], dispatch: dispatch) }
                    else { WaitingBar(width: widths.columns[index] * 0.6).padding(.horizontal, 10) }
                }
                .frame(width: widths.columns[index], alignment: .leading).frame(maxHeight: .infinity)
                .overlay(alignment: .trailing) { Rule() }
                .offset(x: widths.starts[index])
            }
            title.frame(width: widths.title, alignment: .leading).frame(maxHeight: .infinity)
                .background(Ink.surface).overlay(alignment: .trailing) { Rule() }.still()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { Rule(isAcross: true) }
    }

    @ViewBuilder private var title: some View {
        if let row {
            Button { dispatch(.openPage(.init(page: row.id))) } label: {
                HStack(spacing: 6) {
                    if let icon = row.icon { PageMark(icon: icon) }
                    Text(row.title).font(.subheadline.weight(.medium)).foregroundStyle(Ink.text).lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.leading, 20).padding(.trailing, 10).frame(maxHeight: .infinity)
            }
            .buttonStyle(PressStyle(onPress: { dispatch(.pressPage(.init(page: row.id))) }))
            .accessibilityLabel(row.title).accessibilityIdentifier("row:\(row.id)").cardMenu(row.id, row.menu)
        } else { WaitingBar(width: widths.title * 0.6).padding(.leading, 20) }
    }
}

private struct TableCell: View {
    let row: CollectionTableRow
    let column: CollectionColumn
    let cell: CollectionCell
    let dispatch: Dispatch<CollectionAction>

    var body: some View {
        Button { dispatch(.pressCell(.init(page: row.id, property: column.id))) } label: {
            Group {
                switch column.type {
                case .checkbox: CheckMark(isOn: cell.checked)
                case .button:
                    HStack(spacing: 6) {
                        if cell.busy { ProgressView().controlSize(.mini) }
                        Text(column.button ?? column.name).font(.footnote.weight(.medium)).lineLimit(1).foregroundStyle(column.enabled ? Ink.text : Ink.tertiary)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 5).background(Ink.pressed, in: .rect(cornerRadius: WebTheme.Radius.md))
                default: Values(values: cell.values, isStrong: true)
                }
            }
            .padding(.horizontal, 10).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
        .buttonStyle(PressStyle(onPress: { if column.press == .open { dispatch(.pressPage(.init(page: row.id))) } }))
        .disabled(column.type == .button && (!column.enabled || cell.busy))
        .accessibilityLabel("\(column.name) of \(row.title)")
        .accessibilityValue(said)
        .accessibilityAddTraits(column.press == .toggle ? .isToggle : [])
        .accessibilityIdentifier("cell:\(row.id):\(column.id)")
    }

    private var said: String {
        switch column.type {
        case .checkbox: cell.checked ? "checked" : "not checked"
        case .button: cell.busy ? "running" : column.button ?? column.name
        default: cell.values.isEmpty ? "empty" : cell.values.map(\.text).joined(separator: ", ")
        }
    }
}

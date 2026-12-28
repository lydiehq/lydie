import LydieContracts
import SwiftUI

struct CollectionList<Head: View>: View {
    let list: CollectionBody.List
    let canEdit: Bool
    let dispatch: Dispatch<CollectionAction>
    @ViewBuilder let head: Head
    @State private var headHeight: CGFloat = 0
    @State private var slots = RowSlots<CollectionRow>()
    @ScaledMetric(relativeTo: .body) private var line = 22
    @ScaledMetric(relativeTo: .footnote) private var second = 24
    @ScaledMetric(relativeTo: .subheadline) private var headingLine = 20

    private var rowHeight: CGFloat { (24 + line + (list.hasValues ? second : 0)).rounded() }
    private var heading: CGFloat { (26 + headingLine).rounded() }

    var body: some View {
        let items = ListItems(grouped: list.grouped, total: list.total, sections: list.sections)
        ScrollView {
            LazyVStack(spacing: 0) {
                head.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headHeight = $0 }
                ListRows(
                    items: items, check: list.check, hasValues: list.hasValues, canEdit: canEdit, canAdd: list.canAddToSection, rowHeight: rowHeight,
                    heading: heading, slots: slots, dispatch: dispatch
                )
                .equatable()
                if list.phase == .loading { Waiting { ForEach(0..<8, id: \.self) { _ in WaitingRow(hasValues: list.hasValues).frame(height: rowHeight) } } }
                if items.isEmpty { Message(text: list.message) }
                if list.canAdd { NewPageRow { dispatch(.newPage(.init())) } }
            }
            .padding(.bottom, 96)
        }
        .onChange(of: list.rows, initial: true) { slots.take(list.rows, at: \.position, in: items) }
        .saysItems(items, head: headHeight, row: rowHeight, heading: heading, dispatch: dispatch)
    }
}

// Made again only when there are others (`TableRows`).
private struct ListRows: View, @MainActor Equatable {
    let items: ListItems
    let check: CollectionCheck?
    let hasValues: Bool
    let canEdit: Bool
    let canAdd: Bool
    let rowHeight: CGFloat
    let heading: CGFloat
    let slots: RowSlots<CollectionRow>
    let dispatch: Dispatch<CollectionAction>

    static func == (a: Self, b: Self) -> Bool {
        a.items == b.items && a.check == b.check && a.hasValues == b.hasValues && a.canEdit == b.canEdit && a.canAdd == b.canAdd
            && a.rowHeight == b.rowHeight && a.heading == b.heading && a.slots === b.slots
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
                .frame(height: heading)
            case .row(let position):
                Slotted(slot: slots.slot(position)) { CollectionRowView(row: $0, check: check, hasValues: hasValues, canEdit: canEdit, dispatch: dispatch) }
                    .frame(height: rowHeight)
            }
        }
    }

    private struct Slotted<Content: View>: View {
        let slot: RowSlots<CollectionRow>.Slot
        @ViewBuilder let content: (CollectionRow?) -> Content
        var body: some View { content(slot.row) }
    }
}

struct WaitingRow: View {
    let hasValues: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            WaitingBar(width: 200)
            if hasValues { WaitingBar(width: 120, height: 10) }
        }
        .padding(.horizontal, 20).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

// A page of a list, and of a day of the calendar. No row until its part of the view is read.
struct CollectionRowView: View {
    let row: CollectionRow?
    let check: CollectionCheck?
    let hasValues: Bool
    let canEdit: Bool
    let dispatch: Dispatch<CollectionAction>

    var body: some View {
        if let row {
            HStack(spacing: 0) {
                if let check {
                    Button { dispatch(.pressCell(.init(page: row.id, property: check.id))) } label: {
                        CheckMark(isOn: row.checked).padding(.leading, 20).padding(.trailing, 10).frame(maxHeight: .infinity)
                    }
                    .buttonStyle(PressStyle())
                    .disabled(!canEdit)
                    .accessibilityLabel(check.name)
                    .accessibilityValue(row.checked ? "checked" : "not checked")
                    .accessibilityAddTraits(.isToggle)
                    .accessibilityIdentifier("check:\(row.id)")
                }
                Button { dispatch(.openPage(.init(page: row.id))) } label: {
                    HStack(spacing: 8) {
                        if let icon = row.icon { PageMark(icon: icon, size: 20) }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(row.title).font(.callout.weight(.medium)).foregroundStyle(Ink.text).lineLimit(1)
                            if !row.values.isEmpty { Values(values: row.values) }
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.leading, check == nil ? 20 : 0).padding(.trailing, 20).frame(maxHeight: .infinity)
                }
                .buttonStyle(PressStyle(onPress: { dispatch(.pressPage(.init(page: row.id))) }))
                .accessibilityLabel(([row.title] + row.values.map(\.text)).joined(separator: ", "))
                .accessibilityIdentifier("row:\(row.id)")
            }
        } else { WaitingRow(hasValues: hasValues) }
    }
}

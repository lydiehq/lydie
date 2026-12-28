import LydieContracts
import SwiftUI

struct CollectionCalendar<Head: View>: View {
    let calendar: CollectionBody.Calendar
    let canEdit: Bool
    // Where the core asked to scroll (`scrollToPeriod`), until that is done.
    @Binding var goal: Int?
    let dispatch: Dispatch<CollectionAction>
    @ViewBuilder let head: Head
    @State private var page: Int?
    @ScaledMetric(relativeTo: .body) private var scale = 1

    private static var reach: Int { 600 }
    private var perWeek: Int { calendar.weekends ? 7 : 5 }
    private var weekHeight: CGFloat { (32 * min(scale, 1.4)).rounded() + 16 }
    private var rowHeight: CGFloat { (24 + (calendar.hasValues ? 46 : 22) * scale).rounded() }

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                head
                if calendar.days.isEmpty { Message(text: calendar.message) } else {
                    bar
                    weekdays
                    pager
                    day
                    ForEach(calendar.rows) { row in
                        CollectionRowView(row: row, check: calendar.check, hasValues: calendar.hasValues, canEdit: canEdit, dispatch: dispatch).frame(height: rowHeight)
                    }
                    if calendar.phase == .loading { Waiting { WaitingRow(hasValues: calendar.hasValues).frame(height: rowHeight) } } else if calendar.rows.isEmpty { Message(text: calendar.message) }
                }
            }
            .padding(.bottom, 96)
        }
        .onAppear { page = calendar.period }
        .onChange(of: goal) { _, next in
            guard let next else { return }
            go(next)
            goal = nil
        }
        .onChange(of: page) { _, next in
            if let next, next != calendar.period { dispatch(.showPeriod(.init(period: next))) }
        }
    }

    private func go(_ next: Int) {
        guard abs(next) <= Self.reach else { return }
        withAnimation(abs(next - (page ?? 0)) == 1 ? .default : nil) { page = next }
    }

    private var bar: some View {
        let unit = calendar.mode == .week ? "week" : "month"
        return HStack(spacing: 0) {
            Text(calendar.title).font(.title3.weight(.semibold)).foregroundStyle(Ink.text).accessibilityAddTraits(.isHeader).accessibilityIdentifier("period")
            Spacer()
            step("chevron.left", "Previous \(unit)") { go(calendar.period - 1) }
            Button("Today") { dispatch(.pickDay(.init(day: calendar.today))) }.font(.subheadline.weight(.medium)).foregroundStyle(Ink.text)
            step("chevron.right", "Next \(unit)") { go(calendar.period + 1) }
        }
        .padding(.leading, 20).padding(.trailing, 8).dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    private func step(_ symbol: String, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: symbol).font(.callout.weight(.semibold)).foregroundStyle(Ink.text).frame(width: 44, height: 44) }
            .accessibilityLabel(label)
    }

    private var weekdays: some View {
        HStack(spacing: 0) {
            ForEach(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].prefix(perWeek), id: \.self) {
                Text($0).font(.caption).foregroundStyle(Ink.secondary).frame(maxWidth: .infinity).padding(.vertical, 4)
            }
        }
        .padding(.horizontal, 12).accessibilityHidden(true).dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    private var pager: some View {
        ScrollView(.horizontal) {
            LazyHStack(spacing: 0) {
                ForEach(-Self.reach...Self.reach, id: \.self) { period in
                    // State has the days of the period on screen, not of the ones beside it.
                    Days(days: period == calendar.period ? calendar.days : [], perWeek: perWeek, selected: calendar.selected, height: weekHeight, dispatch: dispatch)
                        .padding(.horizontal, 12).containerRelativeFrame(.horizontal).frame(maxHeight: .infinity, alignment: .top)
                }
            }
            .scrollTargetLayout()
        }
        .scrollTargetBehavior(.paging)
        .scrollPosition(id: $page)
        .scrollIndicators(.hidden)
        .frame(height: weekHeight * (calendar.mode == .week ? 1 : 6))
    }

    private var day: some View {
        HStack {
            Text(calendar.selectedLabel).font(.subheadline.weight(.semibold)).foregroundStyle(Ink.text).accessibilityAddTraits(.isHeader).accessibilityIdentifier("selected")
            Spacer()
            if calendar.canAdd { step("plus", "New page on \(calendar.selectedLabel)") { dispatch(.newPageOnDay) } }
        }
        .padding(.leading, 20).padding(.trailing, 8).frame(minHeight: 48)
        .overlay(alignment: .top) { Rule(isAcross: true) }.padding(.top, 8)
    }
}

private struct Days: View {
    let days: [CollectionDay]
    let perWeek: Int
    let selected: String
    let height: CGFloat
    let dispatch: Dispatch<CollectionAction>

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: perWeek), spacing: 0) {
            ForEach(days) { day in
                let isSelected = day.id == selected
                Button { dispatch(.pickDay(.init(day: day.id))) } label: {
                    VStack(spacing: 3) {
                        Text("\(Int(day.id.suffix(2)) ?? 0)").font(.body.weight(day.today ? .bold : .regular))
                            .foregroundStyle(isSelected ? Ink.surface : day.today ? LydieColor.red.mark : day.outside ? Ink.tertiary : Ink.text)
                            .frame(width: height - 16, height: height - 16)
                            .background(isSelected ? (day.today ? LydieColor.red.mark : Ink.text) : .clear, in: .circle)
                        HStack(spacing: 3) { ForEach(0..<min(3, day.count), id: \.self) { _ in Circle().fill(LydieColor.blue.mark).frame(width: 5, height: 5) } }
                            .frame(height: 6).opacity(day.outside ? 0.4 : 1)
                    }
                    .frame(maxWidth: .infinity).frame(height: height, alignment: .top).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(([day.label] + (day.today ? ["today"] : []) + [day.count == 1 ? "1 page" : "\(day.count) pages"]).joined(separator: ", "))
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityIdentifier("day:\(day.id)")
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }
}

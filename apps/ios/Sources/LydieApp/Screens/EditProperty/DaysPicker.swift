import SwiftUI
import UIKit

// The system's calendar. SwiftUI's pickers always have a day, say nothing when it is tapped again, and open on
// this month; here there may be none, or a whole range, and which day a tap sets is the core's to say.
struct DaysPicker: UIViewRepresentable {
    // YYYY-MM-DD, the first and the last.
    let from: String?
    let to: String?
    let today: String
    let onPick: (String) -> Void

    // A range longer than this shows as its two ends.
    private static let most = 1_500
    private static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = .current
        calendar.timeZone = .gmt
        // As the collection's own calendar has it.
        calendar.firstWeekday = 2
        return calendar
    }()
    private static let format = Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day()

    private static func parts(_ day: String) -> DateComponents? {
        (try? format.parse(day)).map { calendar.dateComponents([.calendar, .era, .year, .month, .day], from: $0) }
    }
    fileprivate var days: [DateComponents] {
        guard let from, let first = try? Self.format.parse(from) else { return [] }
        guard let to, let last = try? Self.format.parse(to), last > first else { return [first].map(Self.components) }
        let count = Int(last.timeIntervalSince(first) / 86_400)
        return (count > Self.most ? [first, last] : (0...count).map { first.addingTimeInterval(Double($0) * 86_400) }).map(Self.components)
    }
    private static func components(_ date: Date) -> DateComponents { calendar.dateComponents([.calendar, .era, .year, .month, .day], from: date) }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UICalendarView {
        let view = UICalendarView()
        view.calendar = Self.calendar
        view.timeZone = .gmt
        view.locale = .current
        view.tintColor = UIColor(Ink.text)
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        if let day = Self.parts(from ?? today) { view.visibleDateComponents = day }
        let selection = UICalendarSelectionMultiDate(delegate: context.coordinator)
        selection.setSelectedDates(days, animated: false)
        view.selectionBehavior = selection
        return view
    }

    func updateUIView(_ view: UICalendarView, context: Context) {
        let before = context.coordinator.shown
        context.coordinator.shown = self
        guard let selection = view.selectionBehavior as? UICalendarSelectionMultiDate else { return }
        if selection.selectedDates.compactMap(Self.id) != days.compactMap(Self.id) { selection.setSelectedDates(days, animated: true) }
        // A day that was set elsewhere, as by "Today", may be in another month.
        if from != before.from, let from, let day = Self.parts(from), view.visibleDateComponents.month != day.month || view.visibleDateComponents.year != day.year {
            view.setVisibleDateComponents(day, animated: true)
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UICalendarView, context _: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite else { return nil }
        let fitting = uiView.systemLayoutSizeFitting(
            CGSize(width: width, height: UIView.layoutFittingCompressedSize.height), withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel)
        return CGSize(width: width, height: fitting.height)
    }

    fileprivate static func id(_ day: DateComponents) -> String? {
        guard let year = day.year, let month = day.month, let day = day.day else { return nil }
        return String(format: "%04d-%02d-%02d", year, month, day)
    }

    @MainActor
    final class Coordinator: NSObject, UICalendarSelectionMultiDateDelegate {
        fileprivate var shown: DaysPicker
        init(_ shown: DaysPicker) { self.shown = shown }

        func multiDateSelection(_: UICalendarSelectionMultiDate, didSelectDate day: DateComponents) { DaysPicker.id(day).map(shown.onPick) }
        // A tap on a day that is picked picks it again: what that takes away, State says.
        func multiDateSelection(_ selection: UICalendarSelectionMultiDate, didDeselectDate day: DateComponents) {
            selection.setSelectedDates(shown.days, animated: false)
            DaysPicker.id(day).map(shown.onPick)
        }
    }
}

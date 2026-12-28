import Charts
import LydieContracts
import LydieLogic
import SwiftUI

struct CollectionChartView<Head: View>: View {
    let held: CollectionBody.Chart
    @ViewBuilder let head: Head

    var body: some View {
        ScrollView {
            head
            Group {
                if let message = held.message { Message(text: message) }
                else if let chart = held.chart { Drawing(chart: chart) }
                else { Waiting { WaitingBar(width: 350, height: held.isNumber ? 80 : 240) } }
            }
            .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 96)
        }
    }
}

private struct Drawing: View {
    let chart: CollectionChart

    var body: some View {
        switch chart {
        case .hint(let hint): Message(text: hint.text)
        case .number(let number): NumberChart(number: number)
        case .bars(let bars): BarsChart(marks: bars.marks)
        case .columns(let columns):
            Chart(Array(columns.marks.enumerated()), id: \.offset) { _, mark in
                BarMark(x: .value("Label", mark.label), y: .value("Value", mark.value)).foregroundStyle(mark.color.mark).cornerRadius(WebTheme.Radius.sm).said(mark)
            }
            .frame(height: 240).spoken(columns.marks)
        case .line(let line):
            // More points than half the width cannot be told apart.
            Chart(thinned(line.marks.map(\.value), most: 180), id: \.self) { index in
                let mark = line.marks[index]
                LineMark(x: .value("Label", mark.label), y: .value("Value", mark.value)).foregroundStyle(line.color.mark).said(mark)
            }
            .chartYScale(domain: .automatic(includesZero: line.fromZero)).frame(height: 240).spoken(line.marks)
        case .donut(let donut):
            Chart(Array(donut.marks.enumerated()), id: \.offset) { _, mark in
                SectorMark(angle: .value("Value", mark.value), innerRadius: .ratio(0.62), angularInset: 1).foregroundStyle(mark.color.mark).said(mark)
            }
            .chartOverlay { _ in Text(donut.total).font(.title.weight(.semibold)).foregroundStyle(Ink.text) }
            .frame(height: 240)
        case .heatmap(let heat): Heatmap(heat: heat)
        case .unknown: Message(text: "This chart needs a newer version of Lydie")
        }
    }
}

extension View {
    // Many marks are told as one, by their ends and extremes.
    @ViewBuilder fileprivate func spoken(_ marks: [CollectionMark]) -> some View {
        if marks.count > 12 {
            accessibilityElement(children: .ignore).accessibilityLabel(spokenMarks(marks.map { ChartMark(label: $0.label, text: $0.text, value: $0.value) }))
        } else { self }
    }
}

extension ChartContent {
    fileprivate func said(_ mark: CollectionMark) -> some ChartContent {
        accessibilityLabel(mark.label).accessibilityValue(mark.text).accessibilityIdentifier("mark:\(mark.label)")
    }
}

private struct NumberChart: View {
    let number: CollectionChart.Number
    @ScaledMetric(relativeTo: .largeTitle) private var size = 64

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(number.caption).font(.subheadline).foregroundStyle(Ink.secondary)
            Text(number.text).font(.system(size: size, weight: .semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.4).foregroundStyle(Ink.text)
            if let goal = number.goal {
                ProgressView(value: goal.share).tint(LydieColor.green.mark)
                Text("\(Int((goal.share * 100).rounded()))% of \(goal.text)").font(.subheadline).foregroundStyle(Ink.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
    }
}

// The name above its bar, so both have the whole width at any text size.
private struct BarsChart: View {
    let marks: [CollectionMark]

    var body: some View {
        let most = max(marks.map(\.value).max() ?? 0, .leastNonzeroMagnitude)
        VStack(spacing: 14) {
            ForEach(Array(marks.enumerated()), id: \.offset) { _, mark in
                VStack(spacing: 5) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(mark.label)
                        Spacer()
                        Text(mark.text).fontWeight(.semibold).monospacedDigit()
                    }
                    .font(.subheadline).foregroundStyle(Ink.text)
                    Capsule().fill(Ink.pressed).frame(height: 14).overlay(alignment: .leading) {
                        GeometryReader { Capsule().fill(mark.color.mark).frame(width: max(mark.value > 0 ? 4 : 0, $0.size.width * max(0, mark.value / most))) }
                    }
                }
                .accessibilityElement(children: .ignore).accessibilityLabel(mark.label).accessibilityValue(mark.text)
                .accessibilityIdentifier("mark:\(mark.label)")
            }
        }
    }
}

private struct Heatmap: View {
    let heat: CollectionChart.Heatmap
    private static let calendar: Calendar = {
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = .gmt
        return calendar
    }()

    // State has the days with a value and the last one; which squares there are has to be worked out here.
    private var weeks: [[(id: String, value: Double?)]] {
        let format = Date.ISO8601FormatStyle().year().month().day()
        guard let today = try? format.parse(heat.today), let monday = Self.calendar.dateInterval(of: .weekOfYear, for: today)?.start else { return [] }
        let values = Dictionary(uniqueKeysWithValues: heat.days.map { ($0.id, $0.value) })
        return (0..<heat.weeks).map { week in
            (0..<7).map { day in
                let date = Self.calendar.date(byAdding: .day, value: (week - heat.weeks + 1) * 7 + day, to: monday)!
                let id = format.format(date)
                return (id, date > today ? nil : values[id] ?? 0)
            }
        }
    }

    var body: some View {
        let most = max(heat.days.map(\.value).max() ?? 0, 1)
        ScrollView(.horizontal) {
            HStack(spacing: 3) {
                ForEach(Array(weeks.enumerated()), id: \.offset) { _, week in
                    VStack(spacing: 3) {
                        ForEach(week, id: \.id) { day in
                            RoundedRectangle(cornerRadius: WebTheme.Radius.xs)
                                .fill(day.value.map { $0 > 0 ? heat.color.mark.opacity(0.3 + 0.7 * $0 / most) : Ink.pressed } ?? .clear)
                                .frame(width: 13, height: 13)
                        }
                    }
                }
            }
        }
        .defaultScrollAnchor(.trailing).scrollIndicators(.hidden)
        .accessibilityElement(children: .ignore).accessibilityLabel("\(heat.days.count) days with \(heat.unit)").accessibilityIdentifier("heatmap")
    }
}
